import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFile } from 'child_process';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { google } from 'googleapis';
import mammoth from 'mammoth';
import * as pdfParseModule from 'pdf-parse';
const PDFParseClass: any = (pdfParseModule as any).PDFParse || (pdfParseModule as any).default?.PDFParse || (pdfParseModule as any).default || pdfParseModule;
import * as XLSX from 'xlsx';
import { formatGameDescription } from './src/types';
import { getNormativaForEtapa } from './src/utils/documentHeader';
import {
  selectRelevantBancoGames,
  formatBancoGamesForPrompt,
  isGameInBancoList,
  pickAlternativeGameFromBanco,
  BANCO_JUEGOS_PROPIO,
} from './src/utils/bancoJuegosMatcher';
import { initializeApp } from 'firebase/app';
import { getFirestore, doc, setDoc, getDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';
import firebaseConfig from './firebase-applet-config.json';

dotenv.config();

const fbApp = initializeApp(firebaseConfig);
const db = getFirestore(fbApp, '(default)');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && 'status' in err && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large. Por favor, reduce el tamaño de los documentos seleccionados.' });
  }
  next();
});

// API Key Pool for zero-cost high availability rotation across free Gemini keys
function getApiKeys(): string[] {
  const keys: string[] = [];
  if (process.env.GEMINI_API_KEY) keys.push(process.env.GEMINI_API_KEY.trim());
  if (process.env.GEMINI_API_KEY_2) keys.push(process.env.GEMINI_API_KEY_2.trim());
  if (process.env.GEMINI_API_KEY_3) keys.push(process.env.GEMINI_API_KEY_3.trim());
  if (process.env.GEMINI_API_KEY_4) keys.push(process.env.GEMINI_API_KEY_4.trim());
  
  if (keys.length === 0) {
    throw new Error('La clave GEMINI_API_KEY no está configurada en las variables de entorno.');
  }
  return Array.from(new Set(keys));
}

let keyPoolIndex = 0;

function getGenAIClient(keyIndexOrKey?: number | string): GoogleGenAI {
  let selectedKey = '';
  if (typeof keyIndexOrKey === 'string') {
    selectedKey = keyIndexOrKey;
  } else {
    const keys = getApiKeys();
    const keyIndex = keyIndexOrKey;
    selectedKey = keys[keyIndex !== undefined ? keyIndex % keys.length : keyPoolIndex % keys.length];
  }
  
  return new GoogleGenAI({
    apiKey: selectedKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

let freeKeyPoolIndex = 0;

// Helper to execute Gemini requests with multi-key rotation & free Flash model fallback on 429 / rate limit
async function callGeminiWithRetry(
  req: any,
  ai: GoogleGenAI,
  params: Parameters<typeof ai.models.generateContent>[0],
  maxRetries = 2
) {
  const userApiKey = req?.headers?.['x-user-api-key'] as string | undefined;
  const allKeys = userApiKey ? [userApiKey] : getApiKeys();
  
  // Si hay más de 1 llave, asumimos que la última es la de PAGO (fallback absoluto).
  const isMultiKey = !userApiKey && allKeys.length > 1;
  const freeKeys = isMultiKey ? allKeys.slice(0, allKeys.length - 1) : allKeys;
  const paidKey = isMultiKey ? allKeys[allKeys.length - 1] : null;

  // Ordenamos las llaves para esta petición: rotación entre gratuitas + pago al final
  const keysToTry: string[] = [];
  if (userApiKey || allKeys.length === 1) {
    keysToTry.push(allKeys[0]);
  } else {
    const startIndex = freeKeyPoolIndex % freeKeys.length;
    freeKeyPoolIndex = (freeKeyPoolIndex + 1) % freeKeys.length; // Avanzar rotación para la siguiente petición
    for (let i = 0; i < freeKeys.length; i++) {
      keysToTry.push(freeKeys[(startIndex + i) % freeKeys.length]);
    }
    if (paidKey) keysToTry.push(paidKey);
  }

  const obsoleteModels = ['gemini-1.5-flash', 'gemini-1.5-flash-8b', 'gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-flash'];
  const requestedModel = params.model && !obsoleteModels.includes(params.model)
    ? params.model
    : 'gemini-flash-latest';

  const modelsToTry = [
    requestedModel,
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
  ];
  const uniqueModels = Array.from(new Set(modelsToTry));
  let lastError: any = null;
  const PER_CALL_TIMEOUT_MS = 28000;

  // Intentamos las llaves en el orden óptimo (gratuitas primero, pago al final)
  for (let kIndex = 0; kIndex < keysToTry.length; kIndex++) {
    const currentKey = keysToTry[kIndex];
    const client = getGenAIClient(currentKey);

    for (const modelCandidate of uniqueModels) {
      let attempt = 0;
      while (attempt <= maxRetries) {
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        try {
          const baseConfig = params.config ? { ...params.config } : undefined;
          // Desactivar tokens de pensamiento oculto solo en gemini-flash-latest para evitar cuelgues en JSON grandes
          if (baseConfig && modelCandidate === 'gemini-flash-latest' && baseConfig.thinkingConfig) {
            baseConfig.thinkingConfig = { thinkingBudget: 0 };
          } else if (baseConfig && modelCandidate !== 'gemini-flash-latest' && baseConfig.thinkingConfig) {
            delete baseConfig.thinkingConfig;
          }
          const currentParams = {
            ...params,
            model: modelCandidate,
            ...(baseConfig ? { config: baseConfig } : {}),
          };
          const callStart = Date.now();
          const response = await Promise.race([
            client.models.generateContent(currentParams),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(
                () => reject(new Error(`TIMEOUT_${PER_CALL_TIMEOUT_MS}MS`)),
                PER_CALL_TIMEOUT_MS
              );
            }),
          ]);
          if (timeoutHandle) clearTimeout(timeoutHandle);
          console.log(`[Gemini Key #${kIndex + 1} - ${modelCandidate}] OK en ${((Date.now() - callStart) / 1000).toFixed(1)}s`);
          return response;
        } catch (err: any) {
          if (timeoutHandle) clearTimeout(timeoutHandle);
          lastError = err;
          const errStr = String(err?.message || err || '');
          const statusCode = err?.status || err?.statusCode || err?.code;

          // Si el modelo da 404 o fue retirado, NUNCA reintentar
          if (statusCode === 404 || errStr.includes('404') || errStr.includes('not found') || errStr.includes('no longer available')) {
            console.warn(`[Gemini API Key #${kIndex + 1} - ${modelCandidate}] Modelo no disponible (404), descartando de inmediato.`);
            break;
          }

          const isQuotaOrTransient =
            statusCode === 429 ||
            statusCode === 503 ||
            statusCode === 500 ||
            errStr.includes('429') ||
            errStr.includes('503') ||
            errStr.includes('RESOURCE_EXHAUSTED') ||
            errStr.includes('Quota exceeded') ||
            errStr.includes('quota') ||
            errStr.includes('overloaded');

          if (isQuotaOrTransient && attempt < maxRetries) {
            attempt++;
            const delayMs = attempt * 600 + Math.floor(Math.random() * 200);
            console.warn(`[Gemini API Key #${kIndex + 1} - ${modelCandidate}] Reintento ${attempt}/${maxRetries} en ${delayMs}ms...`);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          } else {
            console.warn(`[Gemini API Key #${kIndex + 1} - ${modelCandidate}] Rotando a siguiente modelo/clave por: ${errStr.substring(0, 100)}`);
            break; // Try next model or next API key
          }
        }
      }
    }
  }

  if (lastError) {
    const errStr = String(lastError?.message || lastError);
    if (errStr.includes('API_KEY_SERVICE_BLOCKED') || errStr.includes('PERMISSION_DENIED') || errStr.includes('API_KEY_INVALID')) {
      throw new Error('La clave API proporcionada no es válida o no tiene permisos para usar Gemini. Si acabas de crearla, Google puede tardar 2-3 minutos en activarla. Asegúrate también de que elegiste "Create API key in new project".');
    }
    if (errStr.includes('503') || errStr.includes('high demand') || errStr.includes('overloaded') || errStr.includes('UNAVAILABLE')) {
      throw new Error('Los servidores de Google Gemini están muy saturados en este momento. Por favor, espera un par de minutos y vuelve a intentarlo.');
    }
    throw lastError;
  }
  throw new Error('El servicio de la API de Gemini no está disponible en este momento. Por favor, inténtalo de nuevo en unos instantes.');
}

// System instruction prompt for Andalusian EF LOMLOE Expert
const getSystemInstructionEF = (etapa?: string, comunidad: string = 'Andalucía') => `
Actúa como un Experto Docente en Educación Física y Desarrollador de Situaciones de Aprendizaje (SdA) para ${etapa || 'Educación Primaria'} en la Comunidad Autónoma de ${comunidad} (España), bajo la normativa vigente de dicha comunidad.
Tus propuestas deben ser pedagógicamente impecables, inclusivas (Marco DUA y atención NEAE), fundamentadas en metodologías activas y estrictamente alineadas con los Criterios de Evaluación y Competencias Específicas de ${comunidad} de Educación Física.
Responde siempre en español profesional, motivador y docente.
`;

/**
 * Safely parses JSON strings returned by AI models, stripping markdown fences,
 * extracting the inner JSON object/array, and cleaning trailing content or control characters.
 */
function safeParseAIJson<T = any>(text: string | undefined | null, defaultValue: T): T {
  if (!text || typeof text !== 'string') return defaultValue;

  let cleaned = text.trim();

  // Strip markdown code fences (```json ... ```)
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '');
    const fenceIdx = cleaned.indexOf('```');
    if (fenceIdx !== -1) {
      cleaned = cleaned.substring(0, fenceIdx).trim();
    }
  }

  // Extract from first { or [ to matching last } or ]
  const firstObj = cleaned.indexOf('{');
  const firstArr = cleaned.indexOf('[');

  let startIdx = -1;
  let endIdx = -1;

  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    startIdx = firstObj;
    endIdx = cleaned.lastIndexOf('}');
  } else if (firstArr !== -1) {
    startIdx = firstArr;
    endIdx = cleaned.lastIndexOf(']');
  }

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    cleaned = cleaned.substring(startIdx, endIdx + 1);
  }

  try {
    return JSON.parse(cleaned);
  } catch (err) {
    console.warn('[safeParseAIJson] Primary JSON parse failed, attempting sanitization...', err);
    try {
      let sanitized = cleaned
        .replace(/,\s*([\}\]])/g, '$1')
        .replace(/\\([^"\\\/bfnrtu])/g, '$1')
        .replace(/[\u0000-\u001F\u007F-\u009F]/g, (c) => (c === '\n' || c === '\r' || c === '\t' ? c : ''));
      return JSON.parse(sanitized);
    } catch (e2) {
      try {
        // Segundo intento de reparación: escapar barras invertidas sueltas
        let aggressive = cleaned
          .replace(/\\/g, '/')
          .replace(/,\s*([\}\]])/g, '$1');
        return JSON.parse(aggressive);
      } catch (e3) {
        console.error('[safeParseAIJson] Failed to parse JSON response:', e2, '\nLength:', text.length);
        return defaultValue;
      }
    }
  }
}

// --- PERSISTENCE & TRIAL CONTROLLER IN FIRESTORE ---

// Vía 1: Trial Blindado con Device Fingerprint (indestructible contra Modo Incógnito)
app.post('/api/auth/trial', async (req, res) => {
  const { email, deviceId, deviceCount } = req.body;
  if (!email) return res.status(400).json({ error: 'Email requerido' });

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanDeviceId = String(deviceId || 'generic_device').trim();

  try {
    const deviceRef = doc(db, 'trial_devices', cleanDeviceId);
    const userTrialRef = doc(db, 'trial_users', cleanEmail);

    const [deviceSnap, userSnap] = await Promise.all([
      getDoc(deviceRef),
      getDoc(userTrialRef),
    ]);

    const deviceData = deviceSnap.exists() ? deviceSnap.data() : null;
    const userData = userSnap.exists() ? userSnap.data() : null;

    const deviceGeneraciones = deviceData?.count ?? Math.max(0, Number(deviceCount) || 0);
    const userGeneraciones = userData?.count ?? 0;
    const effectiveCount = Math.max(deviceGeneraciones, userGeneraciones);

    // 1. Bloqueo si el dispositivo ya consumió el límite de 3 SdAs (incluso en incógnito)
    if (deviceGeneraciones >= 3) {
      const associatedEmail = deviceData?.emails?.[0] || 'otra cuenta';
      return res.status(403).json({
        blocked: true,
        message: `Este dispositivo ya ha consumido las 3 Situaciones de Aprendizaje de prueba gratuitas (incluso en modo incógnito). Te invitamos a registrarte y elegir un plan para continuar creando sin límites.`,
        generacionesUsadas: 3,
        generacionesRestantes: 0,
        associatedEmail,
      });
    }

    // 2. Bloqueo si el email ya consumió las 3 SdAs
    if (userGeneraciones >= 3) {
      return res.status(403).json({
        blocked: true,
        message: `El correo ${cleanEmail} ya ha alcanzado el límite máximo de 3 SdAs de prueba. Por favor, regístrate en la Vía 2 para obtener acceso completo.`,
        generacionesUsadas: 3,
        generacionesRestantes: 0,
      });
    }

    // 3. Registrar o actualizar uso en Firestore
    const newCount = effectiveCount;
    const deviceEmails: string[] = deviceData?.emails || [];
    if (!deviceEmails.includes(cleanEmail)) {
      deviceEmails.push(cleanEmail);
    }

    await Promise.all([
      setDoc(deviceRef, {
        deviceId: cleanDeviceId,
        count: newCount,
        emails: deviceEmails,
        lastAccess: new Date().toISOString(),
      }, { merge: true }),
      setDoc(userTrialRef, {
        email: cleanEmail,
        count: newCount,
        lastDeviceId: cleanDeviceId,
        lastAccess: new Date().toISOString(),
      }, { merge: true }),
    ]);

    return res.json({
      blocked: false,
      generacionesUsadas: newCount,
      generacionesRestantes: Math.max(0, 3 - newCount),
    });
  } catch (error) {
    console.error('Error en /api/auth/trial con Firestore:', error);
    // Fallback de seguridad en memoria si falla la conexión
    return res.json({
      blocked: false,
      generacionesUsadas: Math.min(3, Number(deviceCount) || 0),
      generacionesRestantes: Math.max(0, 3 - (Number(deviceCount) || 0)),
    });
  }
});

// Endpoint para incrementar el conteo de prueba cuando se crea o guarda una SdA
app.post('/api/auth/trial/increment', async (req, res) => {
  const { email, deviceId } = req.body;
  if (!email || !deviceId) return res.status(400).json({ error: 'Email y deviceId requeridos' });

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanDeviceId = String(deviceId).trim();

  try {
    const deviceRef = doc(db, 'trial_devices', cleanDeviceId);
    const userTrialRef = doc(db, 'trial_users', cleanEmail);

    const [deviceSnap, userSnap] = await Promise.all([
      getDoc(deviceRef),
      getDoc(userTrialRef),
    ]);

    const currentDeviceCount = deviceSnap.exists() ? (deviceSnap.data().count || 0) : 0;
    const currentUserCount = userSnap.exists() ? (userSnap.data().count || 0) : 0;
    const newCount = Math.max(currentDeviceCount, currentUserCount) + 1;

    await Promise.all([
      setDoc(deviceRef, { count: newCount, lastAccess: new Date().toISOString() }, { merge: true }),
      setDoc(userTrialRef, { count: newCount, lastAccess: new Date().toISOString() }, { merge: true }),
    ]);

    return res.json({
      success: true,
      generacionesUsadas: newCount,
      generacionesRestantes: Math.max(0, 3 - newCount),
      blocked: newCount >= 3,
    });
  } catch (error) {
    console.error('Error incrementing trial count:', error);
    return res.status(500).json({ error: 'Error actualizando contador' });
  }
});

// Contador en vivo de Fundadores (Límite estricto de 30 - Base inicial: 17 ocupadas)
app.get('/api/auth/founder-stats', async (_req, res) => {
  try {
    const usersRef = collection(db, 'users');
    const q = query(usersRef, where('plan', '==', 'fundador'), where('estadoPago', '==', 'Pagado'));
    const snapshot = await getDocs(q);
    const fundadoresReales = snapshot.size;
    const maxFundadores = 30;
    const fundadoresBase = 17; // 17 plazas ocupadas de 30
    const totalFundadores = Math.min(maxFundadores, fundadoresBase + fundadoresReales);
    const plazasRestantes = Math.max(0, maxFundadores - totalFundadores);

    return res.json({
      totalFundadores,
      maxFundadores,
      plazasRestantes,
      agotado: plazasRestantes <= 0,
    });
  } catch (err) {
    console.error('Error consultando estadísticas de fundadores:', err);
    // En caso de fallo devolvemos 17 de 30 ocupadas (13 disponibles)
    return res.json({
      totalFundadores: 17,
      maxFundadores: 30,
      plazasRestantes: 13,
      agotado: false,
    });
  }
});

// Comprobar si la suscripción de un usuario sigue activa y no ha vencido
app.post('/api/auth/user/check-subscription', async (req, res) => {
  const { email } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return res.status(400).json({ error: 'Email requerido' });

  try {
    const userRef = doc(db, 'users', cleanEmail);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    const userData = snap.data();
    const now = Date.now();
    let isExpired = false;

    // Si tiene fecha de vencimiento definida, comprobar si ya pasó
    if (userData.currentPeriodEnd) {
      const periodEndTime = new Date(userData.currentPeriodEnd).getTime();
      if (now > periodEndTime) {
        isExpired = true;
        // Marcar como Caducado en base de datos
        if (userData.estadoPago === 'Pagado') {
          await setDoc(userRef, { estadoPago: 'Caducado' }, { merge: true });
          userData.estadoPago = 'Caducado';
        }
      }
    }

    return res.json({
      email: cleanEmail,
      estadoPago: isExpired ? 'Caducado' : userData.estadoPago,
      plan: userData.plan || 'mensual',
      currentPeriodEnd: userData.currentPeriodEnd || null,
      isExpired,
      subscriptionStatus: userData.subscriptionStatus || 'active',
    });
  } catch (err) {
    console.error('Error comprobando suscripción:', err);
    return res.status(500).json({ error: 'Error comprobando suscripción' });
  }
});

// Vía 2: Webhook oficial de Stripe para los 3 Planes y control de ciclo de vida
app.post('/api/stripe/webhook', async (req, res) => {
  const event = req.body;
  const eventType = event?.type || 'checkout.session.completed';
  const dataObj = event?.data?.object || event;

  const email =
    dataObj?.customer_details?.email ||
    dataObj?.customer_email ||
    dataObj?.email ||
    event?.email;

  if (!email) {
    return res.json({ received: true, note: 'No email found in event' });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const userRef = doc(db, 'users', cleanEmail);

  try {
    // 1. Identificar el Plan contratado según metadata, producto o monto
    // Mensual: ~13€ | Anual: ~75€ | Fundador: ~59€
    let plan = dataObj?.metadata?.plan || 'mensual';
    const amountTotal = dataObj?.amount_total || dataObj?.amount_paid || 0;
    if (amountTotal >= 7000) {
      plan = 'anual';
    } else if (amountTotal >= 5000 && amountTotal < 7000) {
      plan = 'fundador';
    } else if (amountTotal > 0 && amountTotal < 2000) {
      plan = 'mensual';
    }

    // 2. Calcular fecha de fin de periodo (próxima renovación)
    // Mensual: 30 días | Anual / Fundador: 365 días
    const now = new Date();
    const periodEnd = new Date(now);
    if (plan === 'mensual') {
      periodEnd.setDate(periodEnd.getDate() + 32); // 32 días de margen para facturación mensual
    } else {
      periodEnd.setDate(periodEnd.getDate() + 366); // 366 días para suscripción anual / fundador
    }

    if (eventType === 'checkout.session.completed' || eventType === 'invoice.payment_succeeded') {
      await setDoc(userRef, {
        estadoPago: 'Pagado',
        plan,
        subscriptionStatus: 'active',
        currentPeriodEnd: periodEnd.toISOString(),
        lastPaymentDate: now.toISOString(),
        stripeCustomerId: dataObj?.customer || null,
        stripeSubscriptionId: dataObj?.subscription || null,
        updatedAt: now.toISOString(),
      }, { merge: true });

      console.log(`[Stripe Webhook] Pago exitoso para ${cleanEmail}. Plan: ${plan}, Fin de periodo: ${periodEnd.toISOString()}`);
    } else if (eventType === 'invoice.payment_failed') {
      // El cobro del mes o año siguiente falló (tarjeta caducada o sin fondos)
      await setDoc(userRef, {
        estadoPago: 'Pendiente',
        subscriptionStatus: 'past_due',
        updatedAt: now.toISOString(),
      }, { merge: true });
      console.warn(`[Stripe Webhook] Pago fallido para ${cleanEmail}. Estado actualizado a Pendiente/past_due.`);
    } else if (eventType === 'customer.subscription.deleted') {
      // Suscripción cancelada
      await setDoc(userRef, {
        estadoPago: 'Caducado',
        subscriptionStatus: 'canceled',
        updatedAt: now.toISOString(),
      }, { merge: true });
      console.log(`[Stripe Webhook] Suscripción cancelada para ${cleanEmail}.`);
    }

    return res.json({ received: true, email: cleanEmail, plan });
  } catch (e) {
    console.error(`[Stripe Webhook] Error procesando evento para ${cleanEmail}:`, e);
    return res.status(500).json({ error: 'Error procesando webhook' });
  }
});

// Endpoint de confirmación manual / simulación para desarrollo local
app.post('/api/auth/user/confirm-payment', async (req, res) => {
  const { email, plan = 'mensual' } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return res.status(400).json({ error: 'Email requerido' });

  const userRef = doc(db, 'users', cleanEmail);
  const now = new Date();
  const periodEnd = new Date(now);
  if (plan === 'mensual') {
    periodEnd.setDate(periodEnd.getDate() + 32);
  } else {
    periodEnd.setDate(periodEnd.getDate() + 366);
  }

  try {
    await setDoc(userRef, {
      estadoPago: 'Pagado',
      email: cleanEmail,
      plan,
      subscriptionStatus: 'active',
      currentPeriodEnd: periodEnd.toISOString(),
      lastPaymentDate: now.toISOString(),
      updatedAt: now.toISOString(),
    }, { merge: true });

    return res.json({
      success: true,
      estadoPago: 'Pagado',
      email: cleanEmail,
      plan,
      currentPeriodEnd: periodEnd.toISOString(),
    });
  } catch (e) {
    console.error(`Error confirming payment for ${cleanEmail}:`, e);
    return res.status(500).json({ error: 'Error interno guardando confirmación de pago' });
  }
});

// Endpoint auxiliar para simular pagos en local desde el navegador
app.post('/api/dev/simulate-payment', async (req, res) => {
  const { email, plan = 'fundador' } = req.body;
  if (!email) return res.status(400).json({ error: 'Email requerido' });

  const cleanEmail = String(email).trim().toLowerCase();
  const userRef = doc(db, 'users', cleanEmail);
  const now = new Date();
  const periodEnd = new Date(now);
  if (plan === 'mensual') {
    periodEnd.setDate(periodEnd.getDate() + 32);
  } else {
    periodEnd.setDate(periodEnd.getDate() + 366);
  }

  try {
    await setDoc(userRef, {
      estadoPago: 'Pagado',
      plan,
      subscriptionStatus: 'active',
      currentPeriodEnd: periodEnd.toISOString(),
      lastPaymentDate: now.toISOString(),
    }, { merge: true });

    return res.json({ success: true, email: cleanEmail, plan, currentPeriodEnd: periodEnd.toISOString() });
  } catch (e) {
    return res.status(500).json({ error: 'Error simulando pago' });
  }
});

// API 1: Generar Justificación de la SdA
app.post('/api/ai/generate-justification', async (req, res) => {
  try {
    const { titulo, curso, ciclo, tematica, etapa, comunidad = 'Andalucía' } = req.body;
    if (!titulo || !tematica) {
      return res.status(400).json({ error: 'Título y temática son requeridos.' });
    }

    const ai = getGenAIClient();
    const normativa = getNormativaForEtapa(etapa, comunidad);
    const prompt = `Redacta una justificación pedagógica y motivadora (entre 120 y 200 palabras) para una Situación de Aprendizaje de Educación Física.
Título: "${titulo}"
Curso/Nivel: ${curso} (${ciclo})
Temática principal: ${tematica}

Instrucciones:
- Justifica la pertinencia de la temática según el desarrollo psicoevolutivo del alumnado de ${curso}.
- Conecta explícitamente y textualmente con la relevancia para la vida diaria, el fomento de hábitos saludables, la inclusión DUA y los valores de la normativa vigente de la Comunidad Autónoma de ${comunidad}: cumpliendo estricta y únicamente con lo que establece el ${normativa}. Debes mencionar explícitamente esta ley/decreto.
- Devuelve únicamente el texto de la justificación redactado en Markdown limpio.`;

    const response = await callGeminiWithRetry(req, ai, {
      model: 'gemini-1.5-flash-8b',
      contents: prompt,
      config: {
        systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
        temperature: 0.7,
      },
    });

    res.json({ justificacion: response.text?.trim() || '' });
  } catch (error: any) {
    console.error('Error generating justification:', error);
    res.status(500).json({ error: error.message || 'Error al generar la justificación con IA.' });
  }
});

// API 2: Generar Rúbrica de Evaluación
// API 2: Generar Rúbrica de Evaluación
app.post('/api/ai/generate-rubric', async (req, res) => {
  try {
    const { criterios, etapa, comunidad } = req.body;
    if (!criterios || !Array.isArray(criterios) || criterios.length === 0) {
      return res.status(400).json({ error: 'Se requiere una lista de criterios de evaluación.' });
    }

    const ai = getGenAIClient();
    const prompt = `Actúa como Catedrático Experto en Evaluación Docente de Educación Física y LOMLOE en ${comunidad || 'Andalucía'}.
Genera los descriptores de una Rúbrica de Evaluación Formativa y Cuadrante de Desempeño Motriz para los siguientes Criterios de Evaluación:
${JSON.stringify(criterios, null, 2)}

INSTRUCCIONES PEDAGÓGICAS ESTRICTAS Y MANDATORIAS:
1. Para CADA criterio debes generar OBLIGATORIAMENTE 4 niveles de desempeño progresivos, detallados y 100% personalizados según el contenido motriz concreto del criterio:
   - "Iniciado (1-4)": Describe qué dificultades concretas experimenta el alumno respecto a este criterio motriz y la necesidad de supervisión permanente.
   - "En proceso (5-6)": Describe el desempeño elemental con apoyos, indicaciones o pautas docentes para cumplir el criterio.
   - "Conseguido (7-8)": Describe la ejecución autónoma, correcta, segura y eficaz en las situaciones motrices vinculadas al criterio.
   - "Excelente (9-10)": Describe un dominio sobresaliente, creativo, adaptativo y con liderazgo o colaboración positiva en el grupo para este criterio.
2. TOTALMENTE PROHIBIDO usar frases plantilla genéricas como "Demuestra desempeño acorde al nivel...". CADA descriptor DEBE mencionar los aprendizajes y habilidades específicas del criterio (postura, higiene, cooperación, habilidades motrices, juego limpio, etc.).
3. TOTALMENTE PROHIBIDO usar nombres propios ficticios de alumnos (como "Luis", "Ana", etc.). Usa expresiones docentes impersonales ("Presenta dificultad al...", "Ejecuta con autonomía...", "Demuestra solvencia en...", etc.).
4. PROHIBIDO repetir el mismo texto entre niveles o entre criterios.

Devuelve una respuesta en formato JSON estricto con el siguiente esquema:
[
  {
    "criterioCodigo": "código del criterio (ej: EFI.1.1.a)",
    "criterioTexto": "texto íntegro del criterio curricular",
    "niveles": [
      { "nivel": "Iniciado (1-4)", "descriptor": "redacción personalizada del desempeño motriz con dificultades para este criterio específico" },
      { "nivel": "En proceso (5-6)", "descriptor": "redacción personalizada del desempeño motriz básico y con apoyos para este criterio específico" },
      { "nivel": "Conseguido (7-8)", "descriptor": "redacción personalizada del desempeño motriz autónomo y solvente para este criterio específico" },
      { "nivel": "Excelente (9-10)", "descriptor": "redacción personalizada del desempeño motriz sobresaliente y creativo para este criterio específico" }
    ]
  }
]`;

    try {
      const response = await callGeminiWithRetry(req, ai, {
        model: 'gemini-flash-latest',
        contents: prompt,
        config: {
          systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
          temperature: 0.4,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                criterioCodigo: { type: Type.STRING },
                criterioTexto: { type: Type.STRING },
                niveles: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      nivel: { type: Type.STRING },
                      descriptor: { type: Type.STRING }
                    }
                  }
                }
              }
            }
          }
        },
      });

      const parsed = safeParseAIJson(response.text, []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Validar que no contenga valores corruptos, cruce de niveles ni repeticiones
        const validRubric = parsed.map((item: any) => {
          const rawLevels = Array.isArray(item.niveles) ? item.niveles : [];
          const labels = ['Iniciado (1-4)', 'En proceso (5-6)', 'Conseguido (7-8)', 'Excelente (9-10)'];
          
          const critText = (item.criterioTexto || item.criterioCodigo || 'el criterio motriz').replace(/undefined/gi, '').trim();
          const shortCrit = critText.length > 70 ? critText.substring(0, 70) + '...' : critText;

          const dynamicLevelFallbacks: Record<number, string> = {
            0: `Presenta dificultades para identificar, regular y aplicar de forma práctica: "${shortCrit}". Precisa acompañamiento y guía constante del docente.`,
            1: `Aplica de manera elemental y en situaciones guiadas: "${shortCrit}", requiriendo correcciones o apoyos puntuales para completar la tarea motriz.`,
            2: `Demuestra solvencia, eficacia y autonomía al desarrollar: "${shortCrit}", participando activamente y cumpliendo los objetivos fijados.`,
            3: `Manifiesta un dominio sobresaliente, fluido y creativo en: "${shortCrit}", anticipando respuestas motrices y colaborando constructivamente con el grupo.`
          };

          const levelMatchers = [
            (s: string) => (s.includes('iniciad') || s.includes('iniciac') || s.includes('1-4') || /\bnivel\s*1\b/.test(s)) && !s.includes('excelent') && !s.includes('sobresal'),
            (s: string) => (s.includes('proceso') || s.includes('5-6') || /\bnivel\s*2\b/.test(s) || s.includes('suficiente')),
            (s: string) => (s.includes('consegui') || s.includes('notable') || s.includes('avanzad') || s.includes('7-8') || /\bnivel\s*3\b/.test(s)),
            (s: string) => (s.includes('excelent') || s.includes('sobresal') || s.includes('9-10') || /\bnivel\s*4\b/.test(s)) && !s.includes('iniciad') && !s.includes('1-4'),
          ];

          const usedIndices = new Set<number>();
          const cleanLevels: Array<{ nivel: string; descriptor: string }> = [];
          const seenDescriptors = new Set<string>();

          for (let idx = 0; idx < 4; idx++) {
            const lbl = labels[idx];
            let chosenIndex = -1;

            // 1. Probar si el elemento en la misma posición (idx) encaja con el matcher
            if (rawLevels[idx] && levelMatchers[idx](String(rawLevels[idx]?.nivel || '').toLowerCase()) && !usedIndices.has(idx)) {
              chosenIndex = idx;
            } else {
              // 2. Si no, buscar en los demás elementos no usados
              chosenIndex = rawLevels.findIndex((n: any, rIdx: number) =>
                !usedIndices.has(rIdx) && levelMatchers[idx](String(n?.nivel || '').toLowerCase())
              );
              // 3. Si aún no se encuentra, usar el índice idx si está libre y no viola reglas críticas
              if (chosenIndex === -1 && rawLevels[idx] && !usedIndices.has(idx)) {
                const lvlStr = String(rawLevels[idx]?.nivel || '').toLowerCase();
                if (!(idx === 3 && (lvlStr.includes('iniciad') || lvlStr.includes('1-4')))) {
                  chosenIndex = idx;
                }
              }
            }

            if (chosenIndex !== -1) {
              usedIndices.add(chosenIndex);
            }

            const found = chosenIndex !== -1 ? rawLevels[chosenIndex] : null;
            const rawDesc = (
              found?.descriptor ||
              found?.descripcion ||
              found?.description ||
              found?.texto ||
              found?.desempeno ||
              found?.detalle ||
              (typeof found === 'string' ? found : '')
            );
            let cleanDesc = String(rawDesc || '')
              .replace(/undefined/gi, '')
              .replace(/Luis\/a|Luis|alumn[oa] fictici[oa]/gi, 'El alumnado')
              .trim();

            const isGenericOrEmpty =
              !cleanDesc ||
              cleanDesc.length < 15 ||
              cleanDesc.toLowerCase().includes('demuestra desempeño acorde al nivel') ||
              cleanDesc.toLowerCase().includes('en los aprendizajes del criterio');

            const normalized = cleanDesc.toLowerCase().replace(/\s+/g, ' ');
            // Si está vacío, es genérico o se repite con un nivel anterior:
            if (isGenericOrEmpty || seenDescriptors.has(normalized)) {
              cleanDesc = dynamicLevelFallbacks[idx];
            }

            seenDescriptors.add(cleanDesc.toLowerCase().replace(/\s+/g, ' '));
            cleanLevels.push({
              nivel: lbl,
              descriptor: cleanDesc
            });
          }

          return {
            criterioCodigo: item.criterioCodigo || 'Criterio EF',
            criterioTexto: critText,
            niveles: cleanLevels
          };
        });
        return res.json({ rubrica: validRubric });
      }
    } catch (aiErr) {
      console.warn('[generate-rubric] Gemini AI error, using fallback rubric:', aiErr);
    }

    const fallbackRubric = criterios.map((c: any) => {
      const codigo = c.codigo || c.criterioCodigo || 'Criterio EF';
      const desc = (c.descripcion || c.criterioTexto || 'desarrollo de las capacidades y saberes motrices').replace(/undefined/gi, '').trim();
      return {
        criterioCodigo: codigo,
        criterioTexto: desc,
        niveles: [
          { nivel: 'Iniciado (1-4)', descriptor: `Muestra dificultades para identificar y aplicar los aprendizajes motrices de ${codigo}. Precisa ayuda y guía permanente del docente.` },
          { nivel: 'En proceso (5-6)', descriptor: `Participa con interés y aplica de forma básica las normas y habilidades de ${codigo}, necesitando indicaciones puntuales.` },
          { nivel: 'Conseguido (7-8)', descriptor: `Demuestra solvencia, autonomía y eficacia en el cumplimiento de ${codigo}, integrando las normas y hábitos saludables de forma habitual.` },
          { nivel: 'Excelente (9-10)', descriptor: `Demuestra un dominio sobresaliente y creativo en ${codigo}, anticipando respuestas motrices eficaces y colaborando activamente con el grupo.` },
        ],
      };
    });

    res.json({ rubrica: fallbackRubric });
  } catch (error: any) {
    console.error('Error generating rubric:', error);
    res.status(500).json({ error: error.message || 'Error al generar la rúbrica.' });
  }
});

// API 2b: Generar Rúbrica Personalizada de 4 Niveles por Sesión de Trabajo
app.post('/api/ai/generate-session-rubric', async (req, res) => {
  try {
    const { sesiones, tematica, curso, criteriosSeleccionados = [], etapa } = req.body;
    if (!Array.isArray(sesiones) || sesiones.length === 0) {
      return res.status(400).json({ error: 'Se requiere al menos una sesión de trabajo generada.' });
    }

    const ai = getGenAIClient();

    const summarySesiones = sesiones
      .map((s: any, idx: number) => {
        const mainGames = (s.fases || [])
          .map((f: any) => f.nombreJuego)
          .filter(Boolean)
          .join(', ');
        return `Sesión ${s.numeroSesion || idx + 1}: "${s.titulo || 'Sesión de EF'}" | Objetivo: ${s.objetivoSesion || 'Práctica motriz'} | Juegos: ${mainGames || 'Actividades de EF'}`;
      })
      .join('\n');

    const prompt = `Crea una Rúbrica Criterial y Cualitativa de EVALUACIÓN DE 4 NIVELES adaptada específicamente a CADA UNA de las siguientes sesiones de trabajo de Educación Física (${curso || 'Primaria'}, Temática: "${tematica || 'General'}"):

Criterios de Evaluación LOMLOE seleccionados por el docente:
${JSON.stringify(criteriosSeleccionados || [], null, 2)}

Sesiones de Trabajo a evaluar:
${summarySesiones}

INSTRUCCIONES CRÍTICAS:
Para CADA una de las ${sesiones.length} sesiones:
1. Selecciona 1, 2 o 3 Criterios de Evaluación de la lista anterior que tengan relación directa con las habilidades y juegos motores trabajados en dicha sesión.
2. Escribe la rúbrica de 4 niveles (Iniciado 1-4, En proceso 5-6, Conseguido 7-8, Excelente 9-10) evaluando el desempeño de los estudiantes en los juegos específicos de esa sesión bajo la perspectiva de los Criterios de Evaluación seleccionados.

Devuelve un JSON array de objetos con el siguiente esquema:
[
  {
    "criterioCodigo": "Sesión 1: [Título de la sesión] (Criterios: [Codigos de criterios vinculados])",
    "criterioTexto": "[Resumen de los juegos principales trabajados en la sesión y su vinculación con los Criterios seleccionados]",
    "niveles": [
      { "nivel": "Iniciado (1-4)", "descriptor": "[Descripción cualitativa de desempeño deficiente en los juegos de la sesión respecto al criterio]" },
      { "nivel": "En proceso (5-6)", "descriptor": "[Descripción cualitativa de desempeño básico con ayuda en la sesión respecto al criterio]" },
      { "nivel": "Conseguido (7-8)", "descriptor": "[Descripción cualitativa de desempeño autónomo y fluido en la sesión respecto al criterio]" },
      { "nivel": "Excelente (9-10)", "descriptor": "[Descripción cualitativa de desempeño sobresaliente, creativo y cooperativo en la sesión]" }
    ]
  }
]`;

    try {
      const response = await callGeminiWithRetry(req, ai, {
        model: 'gemini-1.5-flash',
        contents: prompt,
        config: {
          systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
          temperature: 0.3,
          responseMimeType: 'application/json',
        },
      });

      const parsed = safeParseAIJson(response.text, []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const labels = ['Iniciado (1-4)', 'En proceso (5-6)', 'Conseguido (7-8)', 'Excelente (9-10)'];
        const levelMatchers = [
          (s: string) => (s.includes('iniciad') || s.includes('iniciac') || s.includes('1-4') || /\bnivel\s*1\b/.test(s)) && !s.includes('excelent') && !s.includes('sobresal'),
          (s: string) => (s.includes('proceso') || s.includes('5-6') || /\bnivel\s*2\b/.test(s) || s.includes('suficiente')),
          (s: string) => (s.includes('consegui') || s.includes('notable') || s.includes('avanzad') || s.includes('7-8') || /\bnivel\s*3\b/.test(s)),
          (s: string) => (s.includes('excelent') || s.includes('sobresal') || s.includes('9-10') || /\bnivel\s*4\b/.test(s)) && !s.includes('iniciad') && !s.includes('1-4'),
        ];

        const sanitized = parsed.map((item: any, sIdx: number) => {
          const rawLevels = Array.isArray(item.niveles) ? item.niveles : [];
          const usedIndices = new Set<number>();
          const cleanLevels: Array<{ nivel: string; descriptor: string }> = [];
          const seenDescriptors = new Set<string>();

          for (let idx = 0; idx < 4; idx++) {
            const lbl = labels[idx];
            let chosenIndex = -1;
            if (rawLevels[idx] && levelMatchers[idx](String(rawLevels[idx]?.nivel || '').toLowerCase()) && !usedIndices.has(idx)) {
              chosenIndex = idx;
            } else {
              chosenIndex = rawLevels.findIndex((n: any, rIdx: number) =>
                !usedIndices.has(rIdx) && levelMatchers[idx](String(n?.nivel || '').toLowerCase())
              );
              if (chosenIndex === -1 && rawLevels[idx] && !usedIndices.has(idx)) {
                const lvlStr = String(rawLevels[idx]?.nivel || '').toLowerCase();
                if (!(idx === 3 && (lvlStr.includes('iniciad') || lvlStr.includes('1-4')))) {
                  chosenIndex = idx;
                }
              }
            }

            if (chosenIndex !== -1) usedIndices.add(chosenIndex);
            const found = chosenIndex !== -1 ? rawLevels[chosenIndex] : null;
            let cleanDesc = String(found?.descriptor || found?.descripcion || found?.texto || '')
              .replace(/undefined/gi, '')
              .replace(/Luis\/a|Luis|alumn[oa] fictici[oa]/gi, 'El alumnado')
              .trim();

            const normalized = cleanDesc.toLowerCase().replace(/\s+/g, ' ');
            if (!cleanDesc || cleanDesc.length < 15 || seenDescriptors.has(normalized)) {
              if (idx === 0) cleanDesc = `Presenta dificultades para ejecutar los juegos y tareas motrices de la sesión. Requiere ayuda docente permanente.`;
              else if (idx === 1) cleanDesc = `Participa y realiza de forma básica los juegos de la sesión con indicaciones o apoyos puntuales.`;
              else if (idx === 2) cleanDesc = `Demuestra solvencia, fluidez y autonomía en las actividades lúdico-motrices de la sesión.`;
              else cleanDesc = `Manifiesta un dominio sobresaliente y creativo en la sesión, cooperando activamente y dinamizando al grupo.`;
            }

            seenDescriptors.add(cleanDesc.toLowerCase().replace(/\s+/g, ' '));
            cleanLevels.push({ nivel: lbl, descriptor: cleanDesc });
          }

          return {
            criterioCodigo: item.criterioCodigo || `Sesión ${sIdx + 1}`,
            criterioTexto: item.criterioTexto || 'Actividades de práctica motriz',
            niveles: cleanLevels
          };
        });

        return res.json({ rubrica: sanitized });
      }
    } catch (aiErr) {
      console.warn('[generate-session-rubric] Gemini AI error, fallback local por sesión:', aiErr);
    }

    // Dynamic fallback generator linked to criteriosSeleccionados
    const fallbackRubric = sesiones.map((s: any, idx: number) => {
      const mainGames = (s.fases || []).map((f: any) => f.nombreJuego).filter(Boolean).slice(0, 3).join(', ');
      const sesTitle = s.titulo ? `Sesión ${s.numeroSesion || idx + 1}: ${s.titulo}` : `Sesión ${s.numeroSesion || idx + 1}`;

      const matchedCriteria = (criteriosSeleccionados && criteriosSeleccionados.length > 0)
        ? criteriosSeleccionados.slice(idx % criteriosSeleccionados.length, (idx % criteriosSeleccionados.length) + 2).join(', ')
        : 'Criterios LOMLOE EF';

      const descContenidos = mainGames
        ? `Juegos trabajados: ${mainGames} (Vinculados a ${matchedCriteria})`
        : `Objetivo: ${s.objetivoSesion || 'Práctica motriz'} (Vinculados a ${matchedCriteria})`;

      return {
        criterioCodigo: `${sesTitle} [${matchedCriteria}]`,
        criterioTexto: descContenidos,
        niveles: [
          {
            nivel: 'Iniciado (1-4)',
            descriptor: `Presenta dificultades notables para ejecutar las reglas e itinerarios de los juegos de la sesión (${mainGames || 'actividades de EF'}) bajo las exigencias de ${matchedCriteria}. Requiere ayuda docente continua.`,
          },
          {
            nivel: 'En proceso (5-6)',
            descriptor: `Participa activamente en los juegos de la sesión (${mainGames || 'actividades de EF'}) y demuestra una aplicación básica de los indicadores de ${matchedCriteria}, con guía puntual.`,
          },
          {
            nivel: 'Conseguido (7-8)',
            descriptor: `Ejecuta con soltura, autonomía y precisión las actividades de la sesión (${mainGames || 'actividades de EF'}), cumpliendo satisfactoriamente con los estándares de ${matchedCriteria}.`,
          },
          {
            nivel: 'Excelente (9-10)',
            descriptor: `Demuestra un dominio sobresaliente y creativo en los juegos de la sesión (${mainGames || 'actividades de EF'}), superando los requerimientos de ${matchedCriteria} e impulsando la colaboración en grupo.`,
          },
        ],
      };
    });

    res.json({ rubrica: fallbackRubric });
  } catch (error: any) {
    console.error('Error generating session rubric:', error);
    res.status(500).json({ error: error.message || 'Error al generar la rúbrica por sesiones.' });
  }
});

// API 3: Generar o Enriquecer Reto / Producto Final
app.post('/api/ai/generate-final-challenge', async (req, res) => {
  try {
    const { titulo, curso, tematica, metodologia, etapa, comunidad, resumenSesiones, sesiones } = req.body;
    const ai = getGenAIClient();

    // Extraer resumen breve de juegos de las sesiones para alimentar la creatividad con mínimo coste de tokens
    const sesionesContexto = resumenSesiones || (Array.isArray(sesiones) && sesiones.length > 0
      ? sesiones.slice(0, 6).map((s: any, idx: number) => {
          const mainGames = (s.fases || [])
            .filter((f: any) => f.fase?.includes('Principal') || f.fase?.includes('Práctica'))
            .map((f: any) => f.nombreJuego)
            .filter(Boolean)
            .slice(0, 2)
            .join(', ');
          return `S${idx + 1}: ${s.titulo}${mainGames ? ` [${mainGames}]` : ''}`;
        }).join(' | ')
      : '');

    // Prompt optimizado, directo y estructurado
    const prompt = `Actúa como docente de Educación Física y diseña un Desafío Motor o Producto Final muy original, tangible y motivador para culminar esta SdA:
Título: "${titulo || 'SdA Educación Física'}"
Curso: ${curso || 'Educación Primaria'} (${etapa || 'Primaria'})
Temática: ${tematica || 'Habilidades y Juegos Motores'}
Metodología: ${metodologia || 'Metodología Activa y Cooperativa'}
${sesionesContexto ? `Juegos y dinámicas clave de las sesiones: "${sesionesContexto}"` : ''}

CRITERIOS PEDAGÓGICOS OBLIGATORIOS:
1. Modalidad de culminación atractiva y específica para la temática (ej: "Torneo de Retos Cooperativos con tarjetas Fair Play", "Gymkana de Misiones Motrices Gamificadas", "Escape Room Motor Colaborativo", "Festival / Muestra Expresiva Coeducativa", "Circuito de Estaciones Motrices Inclusivas").
2. DESGLOSE EXHAUSTIVO Y REDACCIÓN COMPLETA (PROHIBIDO DEJAR ELEMENTOS EN BLANCO):
   - Si en el reto final se menciona algún elemento como "Decálogo de normas", "Tarjetas de retos", "Pautas de convivencia", "Código de Fair Play" o "Hoja de autoevaluación", la IA DEBE REDACTAR EXPLÍCITAMENTE EL CONTENIDO COMPLETO (por ejemplo, enumerar y redactar las 10 normas concretas del decálogo punto por punto, no solo decir "se elaborará un decálogo").
3. REPRESENTACIONES GRÁFICAS Y FIGURAS VISUALES:
   - Si la temática o el reto habla de figuras corporales (ej. figuras o pirámides de Acrosport, coreografías de expresión corporal, formaciones grupales o circuitos espaciales), DEBEN APARECER DETALLADAS con su descripción visual de distribución (estructura de bases/portores, ágiles, apoyos seguros en escápulas y pelvis, y colocación en pista).
4. Redacción motivante, estructurada y aplicable directamente por el docente en el centro escolar (entre 90 y 160 palabras bien aprovechadas).

Devuelve estrictamente un JSON con este formato:
{
  "tituloReto": "Nombre breve y atractivo del Reto",
  "descripcionReto": "Descripción completa de la actividad culminante integrando las normas redactadas o figuras descritas."
}`;

    let data: any = {};
    try {
      const response = await callGeminiWithRetry(req, ai, {
        model: 'gemini-flash-lite-latest',
        contents: prompt,
        config: {
          systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
          temperature: 0.8,
          responseMimeType: 'application/json',
        },
      });

      data = safeParseAIJson(response.text, {});
    } catch (aiErr) {
      console.warn('[generate-final-challenge] Gemini AI error or slow, using personalized creative challenge:', aiErr);
    }

    const descCandidate = data?.descripcionReto || data?.descripcion || data?.reto || data?.productoFinal;
    if (!descCandidate || typeof descCandidate !== 'string' || descCandidate.trim().length < 20) {
      // Catálogo de variantes creativas y dinámicas para evitar cualquier texto repetitivo
      const sampleNames = Array.isArray(sesiones) && sesiones.length > 0
        ? sesiones.slice(0, 3).map((s: any) => (s.titulo || '').replace(/^Sesión\s*\d+:\s*/i, '')).filter(Boolean).join(', ')
        : tematica;

      const alternativas = [
        {
          titulo: `Gymkana de Retos y Misiones Motrices: "${titulo || tematica}"`,
          desc: `Jornada culminante por estaciones cooperativas en ${curso}, donde los equipos deben resolver desafíos motores progresivos aplicando las habilidades practicadas en las sesiones (${sampleNames}). Cada equipo suma puntos de Juego Limpio y apoyo mutuo para abrir la "caja del reto común", garantizando una participación 100% activa sin eliminaciones.`
        },
        {
          titulo: `Torneo Coeducativo y Feria de Desafíos de ${tematica || 'Educación Física'}`,
          desc: `Encuentro deportivo y lúdico organizado bajo la metodología ${metodologia || 'cooperativa'}. El alumnado de ${curso} demuestra los aprendizajes adquiridos (${sampleNames}) gestionando sus propias rotaciones, el arbitraje dialogado y la autorregulación grupal, finalizando con un podium compartido de deportividad y esfuerzo colectivo.`
        },
        {
          titulo: `Escape Room Motor y Desafío Colaborativo Final`,
          desc: `Gran reto de aventura psicomotriz en el gimnasio o patio exterior para ${curso}. A través de pistas, acertijos motores y estaciones de destreza vinculadas a ${tematica}, los grupos interconectan las dinámicas trabajadas (${sampleNames}) para descifrar el código final mediante la cooperación de todos sus integrantes.`
        }
      ];

      // Selección dinámica aleatoria según timestamp
      const selected = alternativas[Date.now() % alternativas.length];
      data = {
        tituloReto: data?.tituloReto || selected.titulo,
        descripcionReto: selected.desc
      };
    }

    res.json(data);
  } catch (error: any) {
    console.error('Error generating challenge:', error);
    res.status(500).json({ error: error.message || 'Error al generar el reto final.' });
  }
});

// API 4: Generar Sesiones de Trabajo con Gemini (incluyendo lectura de documentación de Google Drive)
app.post('/api/ai/generate-sessions', async (req, res) => {
  try {
    const {
      numSesiones,
      curso,
      ciclo,
      tematica,
      modeloEstructura,
      criteriosSeleccionados,
      saberesSeleccionados = [],
      driveDocumentationText,
      etapa,
    } = req.body;

    const ai = getGenAIClient();

    // Selección ultrarrápida y sin coste de tokens del Banco Propio Crea-Ef (870 juegos)
    const bancoSelection = selectRelevantBancoGames({
      ciclo,
      etapa,
      curso,
      tematica,
      saberesSeleccionados: Array.isArray(saberesSeleccionados) ? saberesSeleccionados : [],
      numSesiones: Number(numSesiones) || 6,
    });
    const bancoPromptBlock = formatBancoGamesForPrompt(bancoSelection);

    let documentationInstruction = '';
    if (driveDocumentationText && driveDocumentationText.trim().length > 0) {
      documentationInstruction = `
JERARQUÍA OBLIGATORIA DE 3 FUENTES (ORDEN DE PRIORIDAD):
1º) PRIORIDAD MÁXIMA — DOCUMENTACIÓN PROPIA DEL DOCENTE (Drive, PDF, Word, Excel adjuntos abajo):
---
${driveDocumentationText.slice(0, 45000)}
---
2º) PRIORIDAD 2 — BANCO PROPIO CREA-EF (juegos reales ya filtrados por ciclo, bloques LOMLOE y dificultad N1-N5):
${bancoPromptBlock}
3º) PRIORIDAD 3 — IA GEMINI: solo crea juegos nuevos si no hay suficientes candidatos válidos o para cubrir un objetivo muy específico.

REGLAS OBLIGATORIAS:
- Examina primero los documentos del docente y etiqueta esos juegos con "origen": "documento".
- Completa el resto de la progresión priorizando juegos del BANCO PROPIO CREA-EF (mantenlos con su nombre exacto y etiqueta "origen": "banco").
- Si un juego del banco tiene una descripción breve, DESARRÓLLALA pedagógicamente en los 5 apartados operativos (Terreno de juego, Roles, Desarrollo del juego, Normas, Variaciones) adaptada a ${curso}.
- Si aportas un juego totalmente nuevo creado por ti, etiquétalo con "origen": "ia".
- Cada fase contiene EXACTAMENTE UN SOLO JUEGO individual (prohibido fusionar dos juegos con "y" o "/").
- En "fuentesUtilizadas", incluye los nombres exactos de los archivos aportados por el docente y "Banco Propio Crea-Ef" si usaste juegos del banco.`;
    } else {
      documentationInstruction = `
JERARQUÍA OBLIGATORIA DE FUENTES (SIN DOCUMENTOS EXTERNOS DEL DOCENTE):
1º) PRIORIDAD PRINCIPAL — BANCO PROPIO CREA-EF (juegos reales ya filtrados para ${curso} / ${ciclo} y ordenados por dificultad N1-N5):
${bancoPromptBlock}
2º) PRIORIDAD SECUNDARIA — IA GEMINI: usa prioritariamente juegos del Banco Propio Crea-Ef (respetando su nombre exacto y marcando "origen": "banco") y solo inventa juegos nuevos ("origen": "ia") si necesitas cubrir un objetivo muy concreto de la temática "${tematica}" que no esté en la lista.

REGLAS DE USO DEL BANCO:
- Selecciona los juegos del banco que mejor encajen en progresión de dificultad (N1 en Calentamiento/Vuelta a la calma; N1→N5 en Parte Principal y a lo largo de las sesiones).
- Como muchos juegos del banco son semillas concisas, DESARRÓLLALOS con total rigor operativo en los 5 apartados obligatorios (Terreno de juego, Roles, Desarrollo del juego, Normas, Variaciones) entre 60 y 90 palabras.
- Prohibido repetir un juego entre sesiones o unir dos juegos en uno.`;
    }

    const prompt = `Diseña una secuencia didáctica completa de EXACTAMENTE ${numSesiones} SESIONES de Educación Física (60 minutos cada una).
Curso/Nivel: ${curso} (${ciclo})
Temática(s) seleccionada(s): ${tematica}
Modelo de Estructura de Sesión: ${modeloEstructura}
Criterios de Evaluación trabajados: ${JSON.stringify(criteriosSeleccionados || [])}

${documentationInstruction}

INSTRUCCIÓN MANDATORIA Y CRÍTICA PARA CADA UNA DE LAS SESIONES (DESDE LA SESIÓN 1 HASTA LA SESIÓN ${numSesiones}):
Debes generar un array "sesiones" con EXACTAMENTE ${numSesiones} OBJETOS DE SESIÓN (desde numeroSesion 1 hasta numeroSesion ${numSesiones}). NINGUNA SESIÓN PUEDE SER ABREVIADA O RESUMIDA.

CURVA PEDAGÓGICA Y PROGRESIÓN OBLIGATORIA POR FASES (SECUENCIA LONGITUDINAL EF):
Las ${numSesiones} sesiones deben construir una progresión didáctica curricular ascendente, coherente, tangible y motivadora en DOS dimensiones simultáneas:

A) PROGRESIÓN LONGITUDINAL ENTRE SESIONES (SESIÓN 1 → SESIÓN ${numSesiones}):
1. SESIÓN 1: EVALUACIÓN INICIAL, ACTIVACIÓN Y RETOS COOPERATIVOS BASE (Nivel medio de dificultad: 1-2/5)
   - Foco: Evaluación diagnóstica inicial de habilidades motrices y patrones de movimiento, acuerdos de aula y normas de seguridad en el gimnasio/pista, activación perceptiva y retos cooperativos base para la cohesión grupal.
2. SESIONES INTERMEDIAS (SESIÓN 2 HASTA SESIÓN ${Math.max(2, numSesiones - 1)}): PROGRESIÓN TÉCNICO/TÁCTICA GRADUAL SEGÚN MODELO ("${modeloEstructura || 'Comprensivo / Cooperativo'}")
   - Foco: Escalada real y perceptible sesión a sesión (S2→nivel 2, S3→nivel 2-3, S4→nivel 3-4, S5+→nivel 4-5). Cada sesión debe apoyarse en los aprendizajes de la sesión anterior y añadir al menos UNA nueva exigencia real: menor tiempo de decisión, espacio más reducido o zonas nuevas, mayor oposición/incertidumbre, roles tácticos o mayor precisión coordinativa.
   - Si el modelo es "comprensivo / TGfU": situaciones modificadas con dilemas tácticos progresivos de invasión, red/muro o bate/campo.
   - Si el modelo es "cooperativo": desafíos grupales con roles rotativos, interdependencia positiva creciente y resolución colectiva más compleja.
   - Si el modelo es "educación física para la salud" o "aventura": autorregulación del esfuerzo, higiene postural y superación de retos motrices en entornos cada vez más exigentes.
3. ÚLTIMA SESIÓN (SESIÓN ${numSesiones}): DESAFÍO FINAL, TORNEO INCLUSIVO O COEVALUACIÓN PRÁCTICA (Nivel medio de dificultad: 4-5/5)
   - Foco: Culminación práctica del producto final de la SdA mediante un gran reto motor colectivo, festival motriz inclusivo, torneo coeducativo de Fair Play o gymkana motriz donde se transfiera todo lo entrenado en las sesiones anteriores, cerrando con una asamblea de coevaluación y transferencia a la vida activa.

B) PROGRESIÓN INTRA-SESIÓN (DENTRO DE CADA SESIÓN, DEL JUEGO 1 AL JUEGO 4):
- Calentamiento (10 min): nivelDificultad 1 — Activación lúdica y perceptiva de baja exigencia.
- Parte Principal / Reto Motriz 1 (10 min): nivelDificultad 1-2 — Tarea analítica/global sencilla de familiarización, sin apenas oposición o con gran margen de éxito.
- Parte Principal / Reto Motriz 2 (10 min): nivelDificultad 2-3 — Introduce primera variable de complejidad (cambio de espacio, regla restrictiva, cooperación en pareja/trío o precisión).
- Parte Principal / Reto Motriz 3 (10 min): nivelDificultad 3-4 — Introduce toma de decisiones, oposición/incertidumbre activa o cooperación estratégica en grupo mayor.
- Parte Principal / Reto Motriz 4 (10 min): nivelDificultad 4-5 — Situación global real, mini-partido modificado, desafío cronometrado o transferencia directa que integra lo trabajado en los Retos 1, 2 y 3.
- Vuelta a la Calma (10 min): nivelDificultad 1 — Regulación fisiológica, respiración y reflexión sobre qué cambió y qué costó más.

CAMPOS OBLIGATORIOS DE PROGRESIÓN EN CADA FASE (OBLIGATORIOS EN EL JSON):
- "nivelDificultad": entero entre 1 y 5 acorde a la escalera anterior.
- "evolucionPedagogica": 1 frase muy concreta (8-18 palabras) explicando qué variable motriz o táctica evoluciona respecto al juego anterior y/o respecto a la sesión previa (ej. "Pasa de pases estáticos en pareja a pases en movimiento con 1 defensor activo").

COHERENCIA MOTRIZ (CONTENIDO POR ENCIMA DEL DISFRAZ):
- Prioriza siempre que el juego sea 100% realista, útil y fiel a los criterios y contenidos curriculares. Integra la temática "${tematica}" de forma natural y orgánica en la ambientación o reglas, SIN forzar mecánicas absurdas ni artificios forzados que resten tiempo de compromiso motor.

REGLA ANTI-REPETICIÓN ESTRICTA Y LISTA NEGRA TRANSVERSAL (100% VARIEDAD MOTRIZ):
- ¡PROHIBIDO REPETIR JUEGOS O DINÁMICAS ENTRE SESIONES! Un juego utilizado en una sesión queda TERMINANTEMENTE EN LISTA NEGRA para todas las sesiones siguientes.
- Cada una de las ${numSesiones} sesiones debe tener un repertorio 100% NUEVO, ORIGINAL Y DIFERENCIADO de juegos.
- Queda totalmente prohibido reutilizar juegos clásicos comodín (ej. "Pilla-pilla", "El rescate", "Balón prisionero", "Cadena humana", "Las cuatro esquinas") en más de una sesión.

¡REGLAS INDISPENSABLES DE CONTENIDO Y ESTRUCTURA DE JUEGOS!:
1. REGLA ESTRICTA DE JUEGO ÚNICO E INDIVIDUAL POR FASE (PROHIBICIÓN TERMINANTE DE JUEGOS FUSIONADOS O COMPUESTOS):
- Cada fase/actividad de la sesión debe contener EXACTAMENTE UN ÚNICO JUEGO individual.
- PROHIBICIÓN ABSOLUTA DE TÍTULOS COMPUESTOS O DOBLES: Está terminantemente prohibido unir dos juegos con la conjunción "y", con barras "/" o con guiones "-" (ejemplos totalmente prohibidos: "Espejos y el Lazarillo", "Las Olas y Coyote y Correcaminos", "La Araña y Cuatro Esquinas", "Tren Ciego y Letras y Números"). Cada juego es una entidad única con un solo nombre y una sola dinámica motriz.
- FILTRADO Y SELECCIÓN INTELIGENTE POR EDAD (${curso}): Si los documentos del docente contienen un banco con muchos juegos (ej. 10, 15 o más), la IA DEBE FILTRAR Y ELEGIR ÚNICAMENTE los juegos individuales que mejor se adapten al curso y desarrollo motor de ${curso} (${ciclo}), descartando los restantes. NUNCA agrupes dos juegos en una ficha para intentar meterlos todos. Si la parte principal tiene 3 o 4 juegos, debe haber 3 o 4 juegos individuales independientes, jamás 6 u 8 embutidos de dos en dos.
2. PRIORIDAD 1 A DOCUMENTOS DEL DOCENTE (DOCUMENT-FIRST): Examina todo el texto de documentos adjuntos (PDF, Word, Excel, Google Drive). Si hay fichas o listas de juegos, INCORPÓRALOS OBLIGATORIAMENTE en las primeras posiciones de las sesiones manteniendo su nombre exacto y dinámica real (siempre como un solo juego individual por fase). Para cada fase incluye un campo "origen": "documento" si proviene de los archivos aportados, o "origen": "ia" si fue propuesto complementariamente por la IA.
3. ADECUACIÓN ESTRICTA A LA EDAD Y NIVEL COGNITIVO/MOTRIZ: Todos los juegos deben ser estrictamente acordes a ${curso} (${ciclo}). Nunca propongas juegos de secundaria en infantil/primer ciclo, ni juegos infantiles en cursos superiores.
4. EXPLICACIONES OPERATIVAS A PIE DE PISTA ("REGLA DE LOS 15 SEGUNDOS"):
El docente debe entender el juego en un solo vistazo. Ficha concisa (entre 60 y 90 palabras por juego) desglosada en:
- Terreno de juego: Espacio y medida aproximada (ej. Media pista polideportiva, 20x15m).
- Roles: Distribución de los alumnos (ej. 3 cazadores con peto rojo y resto libres).
- Desarrollo del juego: Dinámica motriz principal directa (2-3 líneas).
- Normas: 2 viñetas clave (objetivo motor y falta/puntuación).
- Variaciones: 1 variante rápida de progresión de dificultad.

5. JUEGOS CANTADOS Y CANCIONES POPULARES (CERO DUPLICACIÓN):
Si el juego es un juego cantado, canción tradicional, danza, corro o juego de comba (especialmente en Infantil y Primaria):
- En "Desarrollo del juego": Explica ÚNICAMENTE la dinámica motriz y las acciones físicas de los alumnos (desplazamiento, gestos, formación). ¡ESTÁ PROHIBIDO incluir la letra de la canción aquí!
- En el apartado final con encabezado:
🎵 Canción / Letra:
"Escribe aquí las estrofas completas de la canción tradicional UNA SOLA VEZ, sin repetir las instrucciones de juego ni duplicar los versos."
- REGLA ANTI-REPETICIÓN: Cada apartado (Terreno, Roles, Desarrollo, Normas, Variaciones, Canción) debe figurar exactamente una sola vez, sin frases repetidas.

6. GAMIFICACIÓN MOTRIZ TANGIBLE Y FACTIBLE (ENFOQUE DE PISTA ESCOLAR):
Si la metodología seleccionada es Gamificación o Aprendizaje Basado en Juegos:
- PROHIBICIÓN de mecánicas fantasiosas de videojuegos o rol masivo (nada de pociones, barras de maná, 20 cartas por alumno ni apps en pista).
- UTILIZA dinámicas analógicas reales y viables: narrativa inmersiva breve (1 min inicial de contextualización: detectives, rescate espacial, exploradores), mural/tablero visible en la pared del gimnasio, pasaporte de retos con gomets/sellos, y roles motrices reales (capitán de material, juez de fair-play, cronometrador, estratega).

7. DESARROLLO COMPLETO DE CONTENIDOS Y REPRESENTACIONES GRÁFICAS:
- Si alguna actividad o juego habla de normas o códigos (ej. decálogo de normas), deben redactarse explícitamente.
- Si una actividad incluye figuras corporales (como figuras o pirámides de Acrosport, danzas o circuitos), describe con precisión la representación gráfica de las posturas (portores, ágiles, apoyos seguros) y acompáñala de su esquema táctico en pista.

PROPUESTA B - COORDENADAS TÁCTICAS LIGERAS (IA TÁCTICA):
Para cada juego genera un campo "esquemaTactico" ligero con la distribución en pista:
"esquemaTactico": {
  "tipoPista": "pabellon" | "circuito" | "paredon" | "porteria" | "rondo",
  "descripcionCorta": "Breve frase descriptiva (ej. Dos equipos con zona central de pase)",
  "elementos": [
    { "tipo": "alumno", "x": 20, "y": 55, "color": "#0284c7" },
    { "tipo": "flecha", "x": 25, "y": 55, "x2": 75, "y2": 55, "curva": "arriba", "color": "#0f766e" },
    { "tipo": "cono", "x": 50, "y": 65, "label": "1" },
    { "tipo": "alumno", "x": 80, "y": 55, "color": "#b91c1c" }
  ]
}
Tipos válidos: "alumno", "jugador_azul", "jugador_rojo", "portero", "cono", "balon", "aro", "banco", "colchoneta", "porteria", "flecha". Coordenadas x entre 10 y 90, y entre 28 y 78.

${
  ((typeof ciclo === 'string' && (ciclo.toLowerCase().includes('tercer') || ciclo.toLowerCase().includes('3º') || ciclo.toLowerCase().includes('secundaria') || ciclo.toLowerCase().includes('eso'))) ||
   (typeof curso === 'string' && (curso.includes('5º') || curso.includes('6º') || curso.toLowerCase().includes('eso') || curso.toLowerCase().includes('secundaria'))))
    ? `INTEGRACIÓN DE COMPETENCIA DIGITAL EN 3º CICLO / SECUNDARIA (USO PEDAGÓGICO PUNTUAL):
Puedes incorporar de forma puntual y motivadora el uso de herramientas digitales reales (ej. tabletas para autograbación del movimiento o formularios digitales), siempre supeditado al protagonismo motor.`
    : `PROHIBICIÓN ESTRICTA DE DISPOSITIVOS DIGITALES (INFANTIL Y 1º-4º DE PRIMARIA):
ESTÁ TERMINANTEMENTE PROHIBIDO incluir tabletas, teléfonos móviles, lectores de códigos QR, vídeos o pantallas en las actividades o materiales de estas sesiones. El alumnado de Infantil, 1º Ciclo (1º y 2º) y 2º Ciclo (3º y 4º de Primaria) debe realizar práctica motriz 100% viva, analógica y tangible utilizando exclusivamente materiales convencionales de Educación Física (balones, petos, aros, picas, cuerdas, colchonetas, etc.). NUNCA propongas tabletas ni móviles para este curso (${curso}).`
}

ESTRUCTURA OBLIGATORIA DE CADA SESIÓN (60 MINUTOS TOTALES, AL MENOS 4 JUEGOS EN LA PARTE PRINCIPAL):
La Parte Principal (o Exploración / Estaciones) es el bloque más extenso y nuclear de la sesión (40 minutos) y DEBE CONTENER OBLIGATORIAMENTE AL MENOS 4 JUEGOS INDIVIDUALES Y DIFERENTES (10 minutos por juego):
1. Fase 1: "fase": "Calentamiento / Activación Dinámica", "duracionMin": 10 (1 juego motivante de animación)
2. Fase 2: "fase": "Parte Principal / Reto Motriz 1", "duracionMin": 10 (Juego 1 individual: familiarización y técnica)
3. Fase 3: "fase": "Parte Principal / Reto Motriz 2", "duracionMin": 10 (Juego 2 individual: progresión y oposición/cooperación)
4. Fase 4: "fase": "Parte Principal / Reto Motriz 3", "duracionMin": 10 (Juego 3 individual: desafío táctico cooperativo)
5. Fase 5: "fase": "Parte Principal / Reto Motriz 4 (o Aplicación / Torneo)", "duracionMin": 10 (Juego 4 individual: situación real de juego o competición inclusiva)
6. Fase 6: "fase": "Vuelta a la Calma / Reflexión y Hábitos", "duracionMin": 10 (Juego sensorial, calma o puesta en común)

INSTRUCCIÓN MANDATORIA DE PORCENTAJES Y FUENTES:
- Si NO se han adjuntado documentos de Drive ni archivos Excel en el prompt (o no hay contenido previo del usuario):
  "porcentajeDrive": 0,
  "porcentajeBancoJuegos": 0,
  "porcentajeIA": 100,
  "fuentesUtilizadas": []
- Solo si se proporcionaron documentos, calcula el porcentaje real estimado y lista los nombres de archivo exactos aportados por el docente.

Devuelve una respuesta JSON estricta con este formato:
{
  "porcentajeDrive": 0,
  "porcentajeBancoJuegos": 0,
  "porcentajeIA": 100,
  "fuentesUtilizadas": [],
  "sesiones": [
    {
      "numeroSesion": 1,
      "titulo": "Título de la sesión 1",
      "objetivoSesion": "Objetivo pedagógico de la sesión 1",
      "materialesTotales": ["Conos", "Pelotas", "Petos"],
      "fases": [
        {
          "fase": "Calentamiento / Activación Dinámica",
          "duracionMin": 10,
          "nombreJuego": "Activación Inicial",
          "origen": "documento",
          "nivelDificultad": 1,
          "evolucionPedagogica": "Activa patrones de desplazamiento básicos y movilidad articular antes del bloque principal.",
          "descripcion": "Terreno de juego:\nEspacio delimitado de 15x15m con conos.\n\nRoles:\nParejas colaborativas libres en pista.\n\nDesarrollo del juego:\nDesplazamientos continuos realizando cambios de ritmo y movilidad articular imitando figuras motrices.\n\nNormas:\n- Respetar el espacio personal de los compañeros.\n- Reaccionar rápidamente al cambio de consigna.\n\nVariaciones:\n- Cambiar de pareja a la señal sonora.",
          "materiales": ["Conos"],
          "esquemaTactico": {
            "tipoPista": "pabellon",
            "descripcionCorta": "Desplazamientos y parejas",
            "elementos": [
              { "tipo": "alumno", "x": 20, "y": 55, "color": "#0284c7" },
              { "tipo": "flecha", "x": 25, "y": 55, "x2": 75, "y2": 55, "curva": "arriba", "color": "#0f766e" },
              { "tipo": "cono", "x": 50, "y": 65, "label": "1" },
              { "tipo": "alumno", "x": 80, "y": 55, "color": "#b91c1c" }
            ]
          }
        },
        {
          "fase": "Parte Principal / Reto Motriz 1",
          "duracionMin": 10,
          "nombreJuego": "Juego 1: El Rescate Cooperativo",
          "origen": "documento",
          "nivelDificultad": 2,
          "evolucionPedagogica": "Introduce persecución y cooperación básica con roles diferenciados y espacio seguro.",
          "descripcion": "Terreno de juego:\nMedia pista polideportiva (20x15m) con zona segura delimitada con conos.\n\nRoles:\n3 perseguidores con peto rojo y el resto como rescatadores.\n\nDesarrollo del juego:\nLos perseguidores intentan tocar a los compañeros con un balón de espuma. Los tocados quedan congelados con piernas abiertas hasta que otro pasa por debajo para rescatar.\n\nNormas:\n- El toque debe ser suave de cintura para abajo.\n- La zona segura sólo permite permanecer 5 segundos.\n\nVariaciones:\n- Añadir un perseguidor más o rescatar chocando ambas palmas.",
          "materiales": ["Pelotas", "Petos"],
          "esquemaTactico": {
            "tipoPista": "pabellon",
            "descripcionCorta": "Perseguidores y rescatadores",
            "elementos": [
              { "tipo": "alumno", "x": 20, "y": 60, "color": "#0284c7" },
              { "tipo": "flecha", "x": 25, "y": 50, "x2": 75, "y2": 50, "curva": "arriba", "color": "#0284c7" },
              { "tipo": "alumno", "x": 50, "y": 50, "color": "#b91c1c" },
              { "tipo": "cono", "x": 50, "y": 70, "label": "1" },
              { "tipo": "alumno", "x": 80, "y": 60, "color": "#16a34a" }
            ]
          }
        },
        {
          "fase": "Parte Principal / Reto Motriz 2",
          "duracionMin": 10,
          "nombreJuego": "Juego 2: Desafío de Pases en Cadena",
          "origen": "ia",
          "nivelDificultad": 3,
          "evolucionPedagogica": "Añade manipulación de móvil, cooperación en equipo y limitación de desplazamiento con balón.",
          "descripcion": "Terreno de juego:\nPista completa dividida en 4 zonas de paso.\n\nRoles:\nEquipos de 4 jugadores cooperando para completar 5 pases seguidos sin intercepción.\n\nDesarrollo del juego:\nCada equipo intenta progresar pasándose el balón sin caminar más de 3 pasos.\n\nNormas:\n- Balón recuperado tras pase completado.\n- Prohibido contacto físico.\n\nVariaciones:\n- Limitar el tiempo de retención del móvil a 3 segundos.",
          "materiales": ["Balones", "Petos"],
          "esquemaTactico": {
            "tipoPista": "pabellon",
            "descripcionCorta": "Equipos y líneas de pase",
            "elementos": [
              { "tipo": "alumno", "x": 25, "y": 45, "color": "#0284c7" },
              { "tipo": "alumno", "x": 40, "y": 65, "color": "#0284c7" },
              { "tipo": "balon", "x": 30, "y": 50 },
              { "tipo": "alumno", "x": 65, "y": 55, "color": "#b91c1c" }
            ]
          }
        },
        {
          "fase": "Parte Principal / Reto Motriz 3",
          "duracionMin": 10,
          "nombreJuego": "Juego 3: Circuito de Estaciones Tácticas",
          "origen": "ia",
          "nivelDificultad": 4,
          "evolucionPedagogica": "Incrementa la toma de decisiones y la coordinación grupal bajo rotación y oposición reducida.",
          "descripcion": "Terreno de juego:\nTres postas delimitadas en el perímetro de la pista.\n\nRoles:\nGrupos rotativos de 5 alumnos por estación.\n\nDesarrollo del juego:\nCada equipo supera el reto motor de su posta sumando aciertos cooperativos antes de rotar en sentido horario.\n\nNormas:\n- Completar la posta de forma coordinada.\n- Respetar los turnos de lanzamiento.\n\nVariaciones:\n- Añadir un obstáculo de salto o zig-zag.",
          "materiales": ["Picas", "Aros", "Conos"],
          "esquemaTactico": {
            "tipoPista": "circuito",
            "descripcionCorta": "Estaciones periféricas rotativas",
            "elementos": [
              { "tipo": "cono", "x": 25, "y": 50, "label": "1" },
              { "tipo": "alumno", "x": 35, "y": 50, "color": "#0284c7" },
              { "tipo": "aro", "x": 55, "y": 50 },
              { "tipo": "alumno", "x": 75, "y": 50, "color": "#16a34a" }
            ]
          }
        },
        {
          "fase": "Parte Principal / Reto Motriz 4 (o Aplicación)",
          "duracionMin": 10,
          "nombreJuego": "Juego 4: Torneo de Retos Global",
          "origen": "ia",
          "nivelDificultad": 5,
          "evolucionPedagogica": "Integra todas las habilidades previas en situación real de juego colectivo con toma de decisiones continua.",
          "descripcion": "Terreno de juego:\nDos campos simultáneos de 15x15m.\n\nRoles:\nEquipos enfrentados en partido modificado sin contacto.\n\nDesarrollo del juego:\nLos equipos aplican las destrezas practicadas en los juegos anteriores en una situación real y dinámica de juego colectivo.\n\nNormas:\n- Tarjeta verde de Fair Play por cada muestra de compañerismo.\n- Todos los miembros del equipo deben intervenir.\n\nVariaciones:\n- Comodín ofensivo rotativo.",
          "materiales": ["Balones", "Petos"],
          "esquemaTactico": {
            "tipoPista": "pabellon",
            "descripcionCorta": "Juego global con metas",
            "elementos": [
              { "tipo": "alumno", "x": 20, "y": 45, "color": "#0284c7" },
              { "tipo": "alumno", "x": 20, "y": 65, "color": "#0284c7" },
              { "tipo": "balon", "x": 50, "y": 55 },
              { "tipo": "alumno", "x": 80, "y": 45, "color": "#b91c1c" },
              { "tipo": "alumno", "x": 80, "y": 65, "color": "#b91c1c" }
            ]
          }
        },
        {
          "fase": "Vuelta a la Calma / Reflexión y Hábitos",
          "duracionMin": 10,
          "nombreJuego": "El Escáner Corporal y Puesta en Común",
          "origen": "ia",
          "nivelDificultad": 1,
          "evolucionPedagogica": "Reduce activación fisiológica y consolida aprendizajes mediante reflexión compartida.",
          "descripcion": "Terreno de juego:\nZona sombreada o colchonetas en círculo central.\n\nRoles:\nTodos en círculo sentados en postura de relajación.\n\nDesarrollo del juego:\nEjercicios de respiración diafragmática y chequeo de frecuencia cardíaca, cerrando con asamblea de reflexión y hábitos higiénicos.\n\nNormas:\n- Silencio y escucha activa del compañero.\n\nVariaciones:\n- Autoevaluación con el pulgar arriba/abajo.",
          "materiales": ["Colchonetas"]
        }
      ]
    }
  ]
}`;

    // Evaluar afinidad real entre la documentación subida por el docente y la temática elegida
    const docTrimmed = (driveDocumentationText || '').trim();
    const hasUserDocs = docTrimmed.length > 20;
    const themeTokens = Array.from(
      new Set(
        `${tematica || ''}`
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter(
            (w) =>
              w.length >= 4 &&
              !['para', 'como', 'sobre', 'entre', 'juegos', 'juego', 'educacion', 'fisica', 'primaria', 'ciclo', 'actividad', 'actividades', 'sesiones'].includes(w)
          )
      )
    );
    const docNormForMatch = docTrimmed
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const matchedThemeTokens = themeTokens.filter((tok) => docNormForMatch.includes(tok));
    const docRelevanceRatio = themeTokens.length > 0 ? matchedThemeTokens.length / themeTokens.length : (hasUserDocs ? 0.5 : 0);
    const isDocHighlyRelevant = hasUserDocs && (docRelevanceRatio >= 0.4 || matchedThemeTokens.length >= 2);

    const totalSesionesNum = Math.max(1, Number(numSesiones) || 6);
    const tStartAll = Date.now();
    console.log(
      `[generate-sessions] Solicitando ${totalSesionesNum} sesiones en lotes paralelos (${curso} - ${ciclo}) | candidatos banco: ${bancoSelection.totalSelected} | docs usuario: ${hasUserDocs ? `${docTrimmed.length}c (afinidad: ${Math.round(docRelevanceRatio * 100)}%${isDocHighlyRelevant ? ' ALTA' : ''})` : 'no'}`
    );

    // Dividir en lotes de 2 sesiones en paralelo con subconjuntos disjuntos del Banco Propio
    // -> Cero repeticiones, progresión longitudinal real y ~5x más rápido que 1 sola llamada gigante.
    const BATCH_SIZE = 2;
    const batches: { start: number; end: number; idx: number }[] = [];
    for (let s = 1; s <= totalSesionesNum; s += BATCH_SIZE) {
      batches.push({ start: s, end: Math.min(totalSesionesNum, s + BATCH_SIZE - 1), idx: batches.length });
    }

    const totalBatches = batches.length;
    const warmPool = bancoSelection.calentamientos;
    const mainPool = bancoSelection.principales;
    const coolPool = bancoSelection.vueltasCalma;

    const batchPrompts = batches.map(({ start, end, idx }) => {
      const count = end - start + 1;
      const wSlice = warmPool.slice(idx * BATCH_SIZE, (idx + 1) * BATCH_SIZE);
      const mPerBatch = Math.ceil(mainPool.length / totalBatches);
      const mSlice = mainPool.slice(idx * mPerBatch, (idx + 1) * mPerBatch);
      const cSlice = coolPool.slice(idx * BATCH_SIZE, (idx + 1) * BATCH_SIZE);

      const sliceText = [
        'CALENTAMIENTO (elegir 1 distinto por sesión):',
        ...(wSlice.length > 0 ? wSlice : warmPool.slice(0, 3)).map((g) => `- [N${g.nivelDificultad}|B${g.bloqueLOMLOE}] ${g.nombre}: ${g.descripcion.slice(0, 140)}`),
        'PARTE PRINCIPAL (ordenados de menor a mayor dificultad; usar 4 distintos por sesión):',
        ...(mSlice.length > 0 ? mSlice : mainPool.slice(0, 8)).map((g) => `- [N${g.nivelDificultad}|B${g.bloqueLOMLOE}] ${g.nombre}: ${g.descripcion.slice(0, 140)}`),
        'VUELTA A LA CALMA (elegir 1 distinto por sesión):',
        ...(cSlice.length > 0 ? cSlice : coolPool.slice(0, 3)).map((g) => `- [N${g.nivelDificultad}|B${g.bloqueLOMLOE}] ${g.nombre}: ${g.descripcion.slice(0, 140)}`),
      ].join('\n');

      // Particionar la documentación por líneas sin solapamiento para que distintos lotes NO repitan los mismos juegos
      let docSlice = '';
      if (hasUserDocs) {
        const docLines = docTrimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let excerpt = '';
        if (docTrimmed.length <= 1600 && docLines.length <= 12) {
          // Documento corto: asignarlo prioritariamente al Lote 1 (S1-S2); lotes posteriores completan con el Banco Propio
          excerpt = idx === 0 ? docTrimmed : '';
        } else {
          const linesPerBatch = Math.ceil(docLines.length / Math.max(1, totalBatches));
          excerpt = docLines
            .slice(idx * linesPerBatch, (idx + 1) * linesPerBatch)
            .join('\n')
            .slice(0, 20000);
        }

        if (excerpt.trim().length > 0) {
          if (isDocHighlyRelevant) {
            docSlice = `PRIORIDAD 1 ABSOLUTA — DOCUMENTACIÓN DEL DOCENTE (ALTA AFINIDAD CON "${tematica}" — coinciden: ${matchedThemeTokens.join(', ') || 'temática directa'}):
Usa PRIMERO los juegos, retos y dinámicas reales de este tramo asignado de la documentación del docente ("origen": "documento"). Respeta sus nombres exactos y adáptalos al curso ${curso}.
---
${excerpt}
---
`;
          } else {
            docSlice = `PRIORIDAD 1 SI ENCAJA — DOCUMENTACIÓN DEL DOCENTE (afinidad parcial con "${tematica}"):
Aprovecha primero los juegos de este tramo que SÍ encajen con "${tematica}" y ${curso} ("origen": "documento"), descartando los que no correspondan a la temática o edad.
---
${excerpt}
---
`;
          }
        }
      }

      const sourcePriorityRule = isDocHighlyRelevant
        ? `- JERARQUÍA ESTRICTA: La documentación del docente tiene ALTA AFINIDAD con "${tematica}". Llena PRIMERO las fases con juegos de esa documentación ("origen": "documento"). Utiliza el Banco Propio Crea-Ef ("origen": "banco") ÚNICAMENTE para COMPLEMENTAR huecos libres o SUSTITUIR juegos que falten, se repitan o no encajen con ${curso}. Usa "origen": "ia" solo en último recurso.`
        : hasUserDocs
          ? `- JERARQUÍA ESTRICTA: Si algún juego de la documentación del docente encaja bien con "${tematica}" y ${curso}, úsalo primero ("origen": "documento"). Completa el resto prioritariamente con el Banco Propio Crea-Ef ("origen": "banco"), manteniendo su nombre exacto. Usa "origen": "ia" solo si falta algún hueco.`
          : `- Usa prioritariamente los juegos del Banco Propio Crea-Ef manteniendo su nombre exacto y "origen": "banco" (si inventas uno nuevo: "ia").`;

      const bancoHeader = isDocHighlyRelevant
        ? 'BANCO PROPIO CREA-EF (PRIORIDAD 2 — COMPLEMENTO O SUSTITUCIÓN si faltan juegos en la documentación del docente o se repiten):'
        : `BANCO PROPIO CREA-EF (PRIORIDAD ${hasUserDocs ? '2' : 'PRINCIPAL'} — asignado exclusivamente a este bloque para CERO repeticiones):`;

      const stageGuide = Array.from({ length: count }, (_, k) => {
        const sNum = start + k;
        if (sNum === 1) return `- Sesión 1: Diagnóstico inicial, acuerdos y retos cooperativos base (dificultad media 1-2/5).`;
        if (sNum === totalSesionesNum) return `- Sesión ${sNum}: Desafío final, torneo inclusivo/gymkana y coevaluación (dificultad media 4-5/5).`;
        const targetN = Math.min(4, 2 + Math.floor(((sNum - 1) / Math.max(1, totalSesionesNum - 1)) * 3));
        return `- Sesión ${sNum} de ${totalSesionesNum}: Progresión técnico-táctica modelo "${modeloEstructura || 'Competencial'}" (dificultad media ${targetN}/5, mayor exigencia que S${sNum - 1}).`;
      }).join('\n');

      const digitalRule =
        ((typeof ciclo === 'string' && /tercer|3º|secundaria|eso/i.test(ciclo)) ||
          (typeof curso === 'string' && /5º|6º|eso|secundaria/i.test(curso)))
          ? 'Puedes usar recursos digitales puntuales solo si aportan valor motor.'
          : `PROHIBIDO incluir tabletas, móviles, QR o pantallas para ${curso}. 100% práctica motriz analógica.`;

      return `Diseña EXACTAMENTE ${count} SESIÓN(ES) de Educación Física (60 min c/u): desde numeroSesion ${start} hasta numeroSesion ${end} de un total de ${totalSesionesNum}.
Curso: ${curso} (${ciclo}) | Temática: ${tematica} | Modelo: ${modeloEstructura}
Criterios: ${JSON.stringify(criteriosSeleccionados || [])} | Saberes: ${JSON.stringify(saberesSeleccionados || [])}

${docSlice}
${bancoHeader}
${sliceText}

PROGRESIÓN LONGITUDINAL OBLIGATORIA:
${stageGuide}

REGLAS ESTRICTAS:
- Cada sesión tiene EXACTAMENTE 6 fases de 10 min:
  1) "Calentamiento / Activación Dinámica" (N1)
  2) "Parte Principal / Reto Motriz 1" (más sencillo)
  3) "Parte Principal / Reto Motriz 2" (primera variable de complejidad)
  4) "Parte Principal / Reto Motriz 3" (decisión/oposición/cooperación táctica)
  5) "Parte Principal / Reto Motriz 4" (situación global real / transferencia)
  6) "Vuelta a la Calma / Reflexión y Hábitos" (N1)
${sourcePriorityRule}
- Prohibido unir dos juegos con "y" o "/". Cada fase es un único juego individual.
- En cada juego incluye: "nivelDificultad" (1-5), "evolucionPedagogica" (1 frase breve explicando qué evoluciona respecto al juego/sesión anterior) y "descripcion" concisa (55-80 palabras) con los 5 apartados:
  Terreno de juego:\n...\n\nRoles:\n...\n\nDesarrollo del juego:\n...\n\nNormas:\n- ...\n- ...\n\nVariaciones:\n- ...
- NO incluyas el campo "esquemaTactico" (la app lo genera automáticamente para ir más rápido).
- Integra la temática "${tematica}" de forma natural, priorizando siempre el objetivo motor real.
- ${digitalRule}

Devuelve JSON estricto:
{
  "fuentesUtilizadas": ${isDocHighlyRelevant ? '["Documentación del docente", "Banco Propio Crea-Ef"]' : '["Banco Propio Crea-Ef"]'},
  "sesiones": [
    {
      "numeroSesion": ${start},
      "titulo": "...",
      "objetivoSesion": "...",
      "materialesTotales": ["..."],
      "fases": [
        {
          "fase": "Calentamiento / Activación Dinámica",
          "duracionMin": 10,
          "nombreJuego": "...",
          "origen": "${isDocHighlyRelevant ? 'documento' : 'banco'}",
          "nivelDificultad": 1,
          "evolucionPedagogica": "...",
          "descripcion": "Terreno de juego:\\n...\\n\\nRoles:\\n...\\n\\nDesarrollo del juego:\\n...\\n\\nNormas:\\n- ...\\n\\nVariaciones:\\n- ...",
          "materiales": ["..."]
        }
      ]
    }
  ]
}`;
    });

    const batchResults = await Promise.all(
      batchPrompts.map(async (bp, bIdx) => {
        const resBatch = await callGeminiWithRetry(req, ai, {
          model: 'gemini-flash-latest',
          contents: bp,
          config: {
            systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
            temperature: 0.6,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 },
          },
        });
        const p = safeParseAIJson<any>(resBatch.text, {});
        const sArr = Array.isArray(p) ? p : (p.sesiones || []);
        console.log(`[generate-sessions] Lote ${bIdx + 1}/${totalBatches} listo (${sArr.length} sesiones)`);
        return {
          sesiones: sArr,
          fuentes: Array.isArray(p.fuentesUtilizadas) ? p.fuentesUtilizadas : [],
        };
      })
    );

    const parsed = {
      fuentesUtilizadas: Array.from(new Set(batchResults.flatMap((b) => b.fuentes))),
      porcentajeDrive: 0,
      porcentajeBancoJuegos: 0,
      porcentajeIA: 0,
    };
    let sesionesRes: any[] = batchResults
      .flatMap((b) => b.sesiones)
      .sort((a: any, b: any) => (Number(a.numeroSesion) || 0) - (Number(b.numeroSesion) || 0));

    console.log(`[generate-sessions] TOTAL ${sesionesRes.length}/${totalSesionesNum} sesiones en ${((Date.now() - tStartAll) / 1000).toFixed(1)}s`);

    // Ensure array length matches numSesiones requested adhering to pedagogical progression
    if (sesionesRes.length < numSesiones) {
      console.warn(`[API] Gemini devolvió ${sesionesRes.length} sesiones de las ${numSesiones} solicitadas. Auto-completando sesiones restantes con progresión pedagógica por fases...`);
      const existingCount = sesionesRes.length;
      for (let i = existingCount + 1; i <= numSesiones; i++) {
        const isFirst = i === 1;
        const isLast = i === numSesiones;
        const sessionTitle = isFirst
          ? `Sesión 1: Evaluación Inicial, Diagnóstico y Acuerdos de Convivencia`
          : isLast
            ? `Sesión ${i}: Desafío Final, Torneo Inclusivo y Coevaluación`
            : `Sesión ${i}: Progresión Técnico-Táctica y Retos de ${tematica}`;

        const sessionObjective = isFirst
          ? `Diagnóstico de patrones motores base, activación perceptiva y establecimiento de acuerdos de aula en ${tematica}.`
          : isLast
            ? `Transferencia y resolución del reto motor final, festival inclusivo de Fair Play y coevaluación práctica.`
            : `Progresión de habilidades motrices, cooperación y toma de decisiones tácticas en ${tematica}.`;

        sesionesRes.push({
          numeroSesion: i,
          titulo: sessionTitle,
          objetivoSesion: sessionObjective,
          materialesTotales: ['Conos', 'Petos', 'Pelotas', 'Picas'],
          fases: [
            {
              fase: 'Calentamiento / Inicio',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Exploración y Activación Perceptiva Base`
                : isLast
                  ? `Activación Dinámica de Calentamiento para el Gran Desafío`
                  : `Activación Motriz ${i}: Desplazamientos y Movilidad`,
              descripcion: `Terreno de juego:\nPista polideportiva completa delimitada con conos en esquinas.\n\nRoles:\nAlumnado en carrera suave y parejas de movilidad activa.\n\nDesarrollo del juego:\nDesplazamientos continuos variados con cambios de ritmo y movilidad articular reaccionando a consignas de ${tematica}.\n\nNormas:\n- Mantener distancia prudencial para evitar choques.\n- Seguir las consignas de movilidad sin detenerse.\n\nVariaciones:\n- Cambiar de dirección o de compañero de trote a la señal.`,
              materiales: ['Conos'],
              esquemaTactico: {
                tipoPista: 'pabellon',
                descripcionCorta: 'Movilidad articular en medio campo',
                elementos: [
                  { tipo: 'jugador_azul', x: 25, y: 35, label: 'A1' },
                  { tipo: 'jugador_azul', x: 30, y: 40, label: 'A2' },
                  { tipo: 'jugador_rojo', x: 70, y: 60, label: 'B1' },
                  { tipo: 'jugador_rojo', x: 75, y: 65, label: 'B2' },
                  { tipo: 'cono', x: 10, y: 15, label: 'Cono' },
                  { tipo: 'cono', x: 90, y: 85, label: 'Cono' }
                ]
              }
            },
            {
              fase: 'Parte Principal / Práctica',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Reto Diagnóstico: Familiarización con ${tematica}`
                : isLast
                  ? `Fase 1 del Gran Desafío: Retos Cooperativos Colectivos`
                  : `Reto Técnico ${i}.1: Habilidades de Precisión en ${tematica}`,
              descripcion: `Terreno de juego:\nMedia pista dividida en 2 subcampos rectangulares (15x12m).\n\nRoles:\n3 atacantes en posesión y 2 defensores en zona con petos distintivos.\n\nDesarrollo del juego:\nLos atacantes circulan el móvil buscando pases precisos y desmarques hacia la zona de meta sin ser interceptados.\n\nNormas:\n- Distancia de seguridad de 1 metro sin contacto físico.\n- Sumar 1 punto tras completar 4 pases limpios.\n\nVariaciones:\n- Limitar el tiempo de posesión individual a 3 segundos.`,
              materiales: ['Pelotas', 'Petos'],
              esquemaTactico: {
                tipoPista: 'pabellon',
                descripcionCorta: 'Ataque 3x2 con zonas delimitadas',
                elementos: [
                  { tipo: 'jugador_azul', x: 20, y: 30, label: 'A1' },
                  { tipo: 'jugador_azul', x: 20, y: 70, label: 'A2' },
                  { tipo: 'jugador_azul', x: 35, y: 50, label: 'A3' },
                  { tipo: 'balon', x: 28, y: 40, label: 'Móvil' },
                  { tipo: 'jugador_rojo', x: 65, y: 35, label: 'Defensa' },
                  { tipo: 'jugador_rojo', x: 65, y: 65, label: 'Defensa' }
                ]
              }
            },
            {
              fase: 'Parte Principal / Práctica',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Acuerdos y Cooperación Base en Grupos`
                : isLast
                  ? `Fase 2 del Gran Desafío: Estaciones de Aplicación y Puntuación Verde`
                  : `Reto Táctico ${i}.2: Circuito Estratégico en Parejas`,
              descripcion: `Terreno de juego:\n3 estaciones motrices delimitadas en el perímetro de la pista.\n\nRoles:\nGrupos rotativos de 5 alumnos por estación motriz.\n\nDesarrollo del juego:\nCada grupo supera el desafío técnico de su estación motriz sumando aciertos colectivos antes de rotar en sentido horario.\n\nNormas:\n- Completar el recorrido de forma controlada.\n- Respetar el orden de salida en cada posta.\n\nVariaciones:\n- Modificar la distancia al objetivo o añadir un obstáculo.`,
              materiales: ['Petos', 'Picas', 'Conos'],
              esquemaTactico: {
                tipoPista: 'circuito',
                descripcionCorta: 'Circuito perimetral de 3 postas',
                elementos: [
                  { tipo: 'pica', x: 20, y: 50, label: '1️⃣ Posta' },
                  { tipo: 'balon', x: 36, y: 50, label: '➔' },
                  { tipo: 'pica', x: 50, y: 50, label: '2️⃣ Posta' },
                  { tipo: 'balon', x: 65, y: 50, label: '➔' },
                  { tipo: 'pica', x: 80, y: 50, label: '3️⃣ Posta' }
                ]
              }
            },
            {
              fase: 'Parte Principal / Práctica',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Juego de Cohesión Grupal y Toma de Contacto`
                : isLast
                  ? `Fase 3 del Gran Desafío: Torneo Inclusivo de Fair Play`
                  : `Reto Colectivo ${i}.3: Juego Global y Resolución de Dilemas`,
              descripcion: `Terreno de juego:\nCampo central de 20x15m con dos zonas de anotación definidas.\n\nRoles:\nDos equipos mixtos equilibrados de 6 jugadores.\n\nDesarrollo del juego:\nJuego real modificado aplicando los patrones motrices practicados para avanzar mediante pases y anotar en la meta rival.\n\nNormas:\n- No se permite el contacto brusco.\n- Puntuación doble cuando todos tocan el móvil en la jugada.\n\nVariaciones:\n- Incorporar un jugador comodín neutral de apoyo ofensivo.`,
              materiales: ['Pelotas', 'Petos'],
              esquemaTactico: {
                tipoPista: 'pabellon',
                descripcionCorta: 'Juego de aplicación con metas opuestas',
                elementos: [
                  { tipo: 'jugador_azul', x: 22, y: 35, label: 'Azul' },
                  { tipo: 'jugador_azul', x: 22, y: 65, label: 'Azul' },
                  { tipo: 'balon', x: 42, y: 50, label: 'Pase' },
                  { tipo: 'jugador_rojo', x: 76, y: 35, label: 'Rojo' },
                  { tipo: 'jugador_rojo', x: 76, y: 65, label: 'Rojo' }
                ]
              }
            },
            {
              fase: 'Parte Principal / Práctica',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Puesta a Prueba Inicial de Desafíos Motores`
                : isLast
                  ? `Fase 4 del Gran Desafío: Reto Cumbre de Transferencia`
                  : `Reto Situacional ${i}.4: Aplicación Competitiva Limpia`,
              descripcion: `Terreno de juego:\nPista completa dividida en 3 calles longitudinales.\n\nRoles:\nParejas colaborativas de ejecutores y observadores.\n\nDesarrollo del juego:\nPuesta en práctica global de la dinámica de la sesión encadenando secuencias motrices fluidas.\n\nNormas:\n- Cooperar con el compañero para mantener el ritmo de acción.\n- Respetar los límites de la propia calle de juego.\n\nVariaciones:\n- Elegir entre dos niveles de dificultad en cada intento.`,
              materiales: ['Conos', 'Petos'],
              esquemaTactico: {
                tipoPista: 'paredon',
                descripcionCorta: 'Calles longitudinales en parejas',
                elementos: [
                  { tipo: 'jugador_azul', x: 25, y: 50, label: 'A' },
                  { tipo: 'balon', x: 45, y: 50, label: 'Móvil' },
                  { tipo: 'jugador_rojo', x: 75, y: 50, label: 'B' }
                ]
              }
            },
            {
              fase: 'Vuelta a la Calma / Reflexión',
              duracionMin: 10,
              nombreJuego: isFirst
                ? `Asamblea de Diagnóstico y Compromisos de Aula`
                : isLast
                  ? `Asamblea de Coevaluación Práctica y Cierre del Producto Final`
                  : `Reflexión Táctica y Puesta en Común ${i}`,
              descripcion: `Terreno de juego:\nCírculo central del gimnasio sobre esterillas.\n\nRoles:\nTodo el grupo sentado en posición cómoda de asamblea.\n\nDesarrollo del juego:\nEstiramientos pasivos guiados combinados con respiración consciente y asamblea reflexiva sobre los aprendizajes motrices.\n\nNormas:\n- Respetar el turno de palabra en la asamblea.\n- Mantener un tono de voz relajado y pausado.\n\nVariaciones:\n- Expresar con gestos o diana visual el grado de satisfacción.`,
              materiales: ['Esterillas'],
              esquemaTactico: {
                tipoPista: 'rondo',
                descripcionCorta: 'Asamblea circular relajada',
                elementos: [
                  { tipo: 'jugador_azul', x: 25, y: 50, label: 'Alumnos' },
                  { tipo: 'jugador_azul', x: 50, y: 25, label: 'Alumnos' },
                  { tipo: 'jugador_azul', x: 75, y: 50, label: 'Alumnos' },
                  { tipo: 'jugador_azul', x: 50, y: 75, label: 'Alumnos' }
                ]
              }
            },
          ],
        });
      }
    }

    // Post-process all sessions:
    // 1. Strict Transversal Anti-Repetition Blacklist across ALL sessions (no game reused from previous sessions).
    // 2. Ensure game names within each session are UNIQUE.
    // 3. Remove any leftover generic template paragraphs.
    // 4. Format game descriptions cleanly.
    // 5. GUARANTEE AT LEAST 4 MAIN GAMES in Parte Principal / Estaciones (60 min total).
    const transversalBlacklist = new Set<string>();

    sesionesRes.forEach((ses, sIdx) => {
      if (!ses.fases || !Array.isArray(ses.fases)) {
        ses.fases = [];
      }

      // Classify phases into: Warmup, Cooldown, Main games
      const isWarmup = (f: any) =>
        /calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(f.fase || '') ||
        /calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(f.nombreJuego || '');
      const isCooldown = (f: any) =>
        /vuelta a la calma|cierre|reflexi[oó]n|calma|puesta en com[uú]n|evaluaci[oó]n/i.test(f.fase || '') ||
        /calma|relax|estiramiento|reflexi[oó]n/i.test(f.nombreJuego || '');

      let warmup = ses.fases.find(isWarmup);
      let cooldown = [...ses.fases].reverse().find(isCooldown);
      let mainGames = ses.fases.filter((f: any) => f !== warmup && f !== cooldown);

      // If no explicit warmup, take the first phase or create it
      if (!warmup) {
        if (ses.fases.length > 0) {
          warmup = ses.fases[0];
          mainGames = mainGames.filter((f: any) => f !== warmup);
        } else {
          warmup = {
            fase: 'Calentamiento / Activación Dinámica',
            duracionMin: 10,
            nombreJuego: `Activación Motriz Dinámica (Sesión ${sIdx + 1})`,
            descripcion: 'Terreno de juego:\nPista delimitada 15x15m.\n\nRoles:\nTodo el grupo activo libremente en el espacio.\n\nDesarrollo del juego:\nDesplazamientos variados y movilidad articular dinámica con consignas motrices progresivas.\n\nNormas:\n- Evitar contactos manteniendo distancia activa.\n- Reaccionar a las consignas sonoras del docente.\n\nVariaciones:\n- Desplazamientos por parejas en espejo.',
            materiales: ['Conos'],
            origen: 'ia',
          };
        }
      }

      // If no explicit cooldown, take the last phase or create it
      if (!cooldown) {
        if (ses.fases.length > 1 && ses.fases[ses.fases.length - 1] !== warmup) {
          cooldown = ses.fases[ses.fases.length - 1];
          mainGames = mainGames.filter((f: any) => f !== cooldown);
        } else {
          cooldown = {
            fase: 'Vuelta a la Calma / Reflexión y Hábitos',
            duracionMin: 10,
            nombreJuego: 'Calma Sensorial y Diálogo Reflexivo',
            descripcion: 'Terreno de juego:\nCírculo central del pabellón o pista.\n\nRoles:\nTodo el alumnado sentado en asamblea circular.\n\nDesarrollo del juego:\nEjercicios de respiración diafragmática consciente seguidos de una breve ronda de feedback sobre los retos conseguidos y registro de hábitos saludables.\n\nNormas:\n- Escucha activa y respeto al turno de palabra.\n- Participación sincera en la autoevaluación.\n\nVariaciones:\n- Autoevaluación rápida con pulgares (arriba / medio / abajo).',
            materiales: ['Cuaderno de registro'],
            origen: 'ia',
          };
        }
      }

      // GUARANTEE AT LEAST 4 MAIN GAMES
      const defaultMainTitles = [
        'Reto Motriz 1: Familiarización y Habilidades Base',
        'Reto Motriz 2: Cooperación y Progresión Táctica',
        'Reto Motriz 3: Oposición Inclusiva y Toma de Decisiones',
        'Reto Motriz 4: Desafío Colectivo y Situación Real de Juego',
      ];

      while (mainGames.length < 4) {
        const nextIdx = mainGames.length + 1;
        const title = defaultMainTitles[nextIdx - 1] || `Reto Motriz ${nextIdx}: Aplicación y Desafío`;
        mainGames.push({
          fase: `Parte Principal / Reto Motriz ${nextIdx}`,
          duracionMin: 10,
          nombreJuego: `${title} (${tematica || 'General'})`,
          descripcion: `Terreno de juego:\nMedia pista polideportiva (20x15m) delimitada con conos.\n\nRoles:\nEquipos heterogéneos rotativos de 4-5 participantes.\n\nDesarrollo del juego:\nDesafío motriz de aplicación de ${tematica || 'habilidades motrices'} donde cada equipo debe resolver una situación problema cooperativa con progresión de dificultad motriz.\n\nNormas:\n- Participación y pase activo de todos los integrantes del equipo antes de puntuar.\n- Sin eliminaciones: sistema de retos acumulativos o reincorporación inmediata.\n\nVariaciones:\n- Variar el tamaño del móvil o la distancia de interacción para adaptar el reto.`,
          materiales: ['Balones', 'Petos', 'Conos'],
          origen: 'ia',
          esquemaTactico: {
            tipoPista: 'pabellon',
            descripcionCorta: `Reto motriz ${nextIdx} por subgrupos`,
            elementos: [
              { tipo: 'alumno', x: 25, y: 50, color: '#0284c7' },
              { tipo: 'cono', x: 50, y: 50, label: 'Zona' },
              { tipo: 'alumno', x: 75, y: 50, color: '#b91c1c' },
              { tipo: 'flecha', x: 30, y: 50, x2: 70, y2: 50, curva: 'recta', color: '#0f766e' },
            ],
          },
        });
      }

      // Balance durations: 10 min each for 1 warmup + 4 main games + 1 cooldown = 60 min
      warmup.duracionMin = 10;
      mainGames.forEach((mg: any, idx: number) => {
        mg.duracionMin = 10;
        if (!mg.fase || !/principal|estaci[oó]n|exploraci[oó]n|reto/i.test(mg.fase)) {
          mg.fase = `Parte Principal / Reto Motriz ${idx + 1}`;
        }
      });
      cooldown.duracionMin = 10;

      // Reassemble fases
      ses.fases = [warmup, ...mainGames, cooldown];

      // Formatting and transversal anti-repetition blacklist enforcement
      const seenNamesInSession = new Set<string>();
      ses.fases.forEach((f: any, idx: number) => {
        let gameName = String(f.nombreJuego || `Juego ${idx + 1}`).trim();
        const normalizeKey = (n: string) =>
          n.toLowerCase().replace(/^(juego\s*\d*[:.-]?\s*)/i, '').replace(/\s+/g, ' ').trim();
        const norm = normalizeKey(gameName);

        // Check if already used in a previous session (transversal blacklist) or earlier in this session
        // Si hay duplicado, sustituirlo automáticamente por un juego real distinto del Banco Propio Crea-Ef
        if ((transversalBlacklist.has(norm) && norm.length > 3) || seenNamesInSession.has(norm)) {
          const replacement = pickAlternativeGameFromBanco({
            faseLabel: f.fase || '',
            ciclo,
            etapa,
            curso,
            tematica,
            saberesSeleccionados: Array.isArray(saberesSeleccionados) ? saberesSeleccionados : [],
            excludeNames: Array.from(transversalBlacklist),
            targetDifficulty: typeof f.nivelDificultad === 'number' ? f.nivelDificultad : undefined,
          });
          if (replacement) {
            gameName = replacement.nombre;
            f.nombreJuego = replacement.nombre;
            f.origen = 'banco';
            f.nivelDificultad = replacement.nivelDificultad;
            f.materiales = replacement.materiales.length > 0 ? replacement.materiales : ['Sin material'];
            f.descripcion = `Terreno de juego:\n${replacement.lugar || 'Pista polideportiva delimitada con conos.'}\n\nRoles:\n${replacement.organizacion || 'Grupos o parejas activas.'}\n\nDesarrollo del juego:\n${replacement.descripcion}\n\nNormas:\n${replacement.reglas || '- Respetar normas de seguridad y juego limpio.'}\n\nVariaciones:\n${replacement.variantes || '- Ajustar el espacio o el reto cooperativo.'}`;
            f.evolucionPedagogica = `Sustituido automáticamente desde Banco Propio Crea-Ef para evitar repeticiones (Nivel ${replacement.nivelDificultad}/5).`;
          } else {
            gameName = `${gameName} (Variante S${sIdx + 1}.${idx + 1})`;
            f.nombreJuego = gameName;
          }
        }

        seenNamesInSession.add(normalizeKey(gameName));
        transversalBlacklist.add(normalizeKey(gameName));

        if (f.descripcion) {
          let descStr = String(f.descripcion);
          if (descStr.includes('El juego inicia con la señal sonora del docente')) {
            descStr = descStr.replace(
              /- Secuencia de juego y normas: El juego inicia con la señal sonora del docente\. Los participantes se desplazan controladamente por la zona delimitada buscando alcanzar la meta o completar el reto motor\. Se aplican normas de cooperación y oposición limpia: respetando el turno de acción, pasando el móvil a compañeros desmarcados para anotar o evitar la interceptación rival, y rotando posiciones tras cada ciclo de puntuación\./g,
              `Desarrollo del juego: Inicio mediante consigna docente. Se desarrolla la dinámica específica de ${gameName} enfocada en la temática ${tematica}, cumpliendo la secuencia motriz.`
            );
          }
          f.descripcion = formatGameDescription(descStr);
        }
      });
    });

    const hasAnyDocs = Boolean(driveDocumentationText && driveDocumentationText.trim().length > 20);
    const hasBancoJuegos = Boolean(
      driveDocumentationText &&
      (driveDocumentationText.includes('BANCO DE JUEGOS') ||
       driveDocumentationText.includes('Excel') ||
       driveDocumentationText.includes('EXCEL') ||
       driveDocumentationText.includes('.xlsx') ||
       driveDocumentationText.includes('.csv') ||
       /banco.*juegos/i.test(driveDocumentationText))
    );
    const hasDriveDocs = hasAnyDocs && !hasBancoJuegos;

    // Detect actual origins from generated games (Docs Usuario vs Banco Propio Crea-Ef vs IA Gemini)
    let docGamesCount = 0;
    let bancoGamesCount = 0;
    let totalGamesCount = 0;
    const docTextLower = (driveDocumentationText || '').toLowerCase();

    sesionesRes.forEach((ses) => {
      if (Array.isArray(ses.fases)) {
        ses.fases.forEach((f: any) => {
          totalGamesCount++;
          const nameLower = String(f.nombreJuego || '').toLowerCase().trim();
          const matchesUserDoc = hasAnyDocs && nameLower.length > 3 && docTextLower.includes(nameLower);
          const matchesOwnBanco = isGameInBancoList(String(f.nombreJuego || ''), bancoSelection.allCandidateNamesNormalized);

          if (matchesUserDoc) {
            docGamesCount++;
            f.origen = 'documento';
          } else if (f.origen === 'documento' && hasAnyDocs) {
            docGamesCount++;
            f.origen = 'documento';
          } else if (f.origen === 'banco' || matchesOwnBanco) {
            bancoGamesCount++;
            f.origen = 'banco';
          } else {
            f.origen = 'ia';
          }
        });
      }
    });

    let pDrive = 0;
    let pBanco = 0;
    let pIA = 100;

    if (totalGamesCount > 0) {
      pDrive = Math.round((docGamesCount / totalGamesCount) * 100);
      pBanco = Math.round((bancoGamesCount / totalGamesCount) * 100);
      pIA = Math.max(0, 100 - pDrive - pBanco);
    }

    let cleanFuentes: string[] = Array.isArray(parsed.fuentesUtilizadas) ? [...parsed.fuentesUtilizadas] : [];
    if (!hasAnyDocs) {
      cleanFuentes = cleanFuentes.filter((f: string) => !/drive|carpeta|ud_|documento|archivo/i.test(f));
    }
    if (bancoGamesCount > 0 && !cleanFuentes.some((f) => /banco propio crea-ef/i.test(f))) {
      cleanFuentes.unshift(`Banco Propio Crea-Ef (${BANCO_JUEGOS_PROPIO.length} juegos)`);
    }
    if (bancoGamesCount === 0) {
      cleanFuentes = cleanFuentes.filter((f: string) => !/banco propio crea-ef/i.test(f));
    }

    res.json({
      sesiones: sesionesRes,
      porcentajeDrive: pDrive,
      porcentajeBancoJuegos: pBanco,
      porcentajeIA: pIA,
      fuentesUtilizadas: cleanFuentes,
    });
  } catch (error: any) {
    console.error('Error generating sessions:', error);
    res.status(500).json({ error: error.message || 'Error al generar las sesiones con IA.' });
  }
});

// API: Enriquecer y Cumplimentar Explicación Completa de un Juego / Actividad
app.post('/api/ai/enrich-game-description', async (req, res) => {
  try {
    const { nombreJuego, descripcion, tematica, curso, etapa, comunidad } = req.body;
    const ai = getGenAIClient();

    const prompt = `Actúa como Catedrático Experto en Didáctica de la Educación Física y LOMLOE en ${comunidad || 'Andalucía'}.
Completa, re-genera o desarrolla en su totalidad el siguiente juego/actividad para Educación Física (${curso || 'Educación Primaria'}, temática: "${tematica || 'General'}"):

Nombre del juego actual: "${nombreJuego || 'Juego o Actividad de EF'}"
Explicación o notas existentes: "${descripcion || ''}"

INSTRUCCIÓN CRÍTICA:
1. Si la explicación existente es breve, escasa, vacía o no tiene datos suficientes para explicar el juego, DEBES SUSTITUIR O REGENERAR EL JUEGO POR COMPLETO proponiendo un juego específico, tradicional o innovador de Educación Física perfecto para la temática "${tematica || 'General'}" y nivel "${curso || 'Primaria'}".
2. Redacta una explicación concisa y directa (70-110 palabras), operativa para el docente a pie de pista.
3. Debes estructurar la explicación en los 5 apartados obligatorios (sin textos extensos ni rotaciones DUA redundantes):

Terreno de juego:
Señala dónde se juega con una medida aproximada (ej. Media pista polideportiva, 20x15m delimitada con conos).

Roles:
Señala los roles del alumnado (ej. 4 atacantes con peto amarillo y defensores libres). Obvia la posición del profesorado y las rotaciones DUA individuales.

Desarrollo del juego:
Explicación concisa y directa de cómo se juega (máximo 3-4 líneas).

Normas:
Normas claras y directas en viñetas (faltas, puntuación y objetivo motor).

Variaciones:
1 o 2 variantes prácticas para adaptar el juego.

Devuelve un JSON estricto con:
{
  "nombreJuego": "Nombre definitivo del juego (mantener el original o nuevo si se sustituyó por falta de datos)",
  "descripcionEnriquecida": "..."
}`;

    const response = await callGeminiWithRetry(req, ai, {
      model: 'gemini-1.5-flash',
      contents: prompt,
      config: {
        systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
        temperature: 0.7,
        responseMimeType: 'application/json',
      },
    });

    const parsed = safeParseAIJson<any>(response.text, {});
    const textRes = parsed.descripcionEnriquecida || parsed.descripcion || response.text || '';
    const formatted = formatGameDescription(textRes);
    res.json({
      nombreJuego: parsed.nombreJuego || nombreJuego,
      descripcionEnriquecida: formatted,
    });
  } catch (error: any) {
    console.error('Error enriching game description:', error);
    res.status(500).json({ error: error.message || 'Error al enriquecer la descripción del juego.' });
  }
});

// API: Enriquecer / Autocompletar Sesión Completa con IA (Emergencia con Nuevos Juegos y Alineación Curricular)
app.post('/api/ai/enrich-full-session', async (req, res) => {
  try {
    const {
      sesion,
      numeroSesion = 1,
      totalSesiones = 6,
      tematica = 'Educación Física',
      curso = 'Primaria',
      ciclo = 'Primer Ciclo',
      etapa = 'Primaria',
      comunidad = 'Andalucía',
      modeloEstructura = 'Comprensivo / Cooperativo',
      criteriosSeleccionados = [],
      saberesSeleccionados = [],
      juegosEliminados = [],
      juegosExistentes = [],
      driveDocumentationText,
    } = req.body;

    if (!sesion || !sesion.fases) {
      return res.status(400).json({ error: 'Datos de sesión incompletos.' });
    }

    const ai = getGenAIClient();

    const currentNames = (sesion.fases || []).map((f: any) => String(f.nombreJuego || '')).filter(Boolean);
    const bancoEnrichSelection = selectRelevantBancoGames({
      ciclo,
      etapa,
      curso,
      tematica,
      saberesSeleccionados: Array.isArray(saberesSeleccionados) ? saberesSeleccionados : [],
      blacklist: [...(juegosEliminados || []), ...(juegosExistentes || []), ...currentNames],
      numSesiones: 2,
    });
    const bancoEnrichBlock = formatBancoGamesForPrompt(bancoEnrichSelection);

    let documentationNotice = '';
    if (driveDocumentationText && driveDocumentationText.trim().length > 0) {
      documentationNotice = `
DOCUMENTACIÓN ADJUNTA DEL DOCENTE (PDF, WORD, EXCEL O DRIVE):
---
${driveDocumentationText.slice(0, 25000)}
---
Si en la documentación hay bancos de juegos acordes al curso y temática que no hayan sido eliminados ni repetidos, extrae de ahí primero ("origen": "documento").

BANCO PROPIO CREA-EF (PRIORIDAD 2 — candidatos ya filtrados y libres de repetidos/eliminados):
${bancoEnrichBlock}
Usa estos juegos para completar huecos ("origen": "banco") desarrollando sus 5 apartados operativos.`;
    } else {
      documentationNotice = `
BANCO PROPIO CREA-EF (PRIORIDAD PRINCIPAL — candidatos ya filtrados y libres de repetidos/eliminados):
${bancoEnrichBlock}
Prioriza estos juegos reales para completar las fases faltantes ("origen": "banco"), desarrollando cada ficha en los 5 apartados operativos. Usa "origen": "ia" solo si necesitas inventar un juego totalmente nuevo.`;
    }

    const prompt = `Actúa como Catedrático de Educación Física y Diseñador Curricular LOMLOE de máximo nivel.
El docente está trabajando en la Sesión ${numeroSesion} de ${totalSesiones} de la Situación de Aprendizaje.
Ha eliminado uno o varios juegos insatisfactorios de esta sesión (actualmente quedan ${sesion.fases.length} actividades) y solicita:
¡COMPLETAR LA SESIÓN CON NUEVOS JUEGOS ORIGINALES Y RIGUROSAMENTE ALINEADOS CON LOS CONTENIDOS Y CRITERIOS SELECCIONADOS!

PARÁMETROS CURRICULARES OBLIGATORIOS DE LA SDA:
- Curso / Nivel: ${curso} (${ciclo}) - Etapa: ${etapa}
- Temática Central: "${tematica}"
- Contenidos / Saberes Básicos seleccionados por el docente: ${JSON.stringify(saberesSeleccionados || [])}
- Criterios de Evaluación trabajados: ${JSON.stringify(criteriosSeleccionados || [])}
- Modelo Pedagógico: "${modeloEstructura || 'Comprensivo / Cooperativo'}"

ESTADO ACTUAL DE LA SESIÓN TRAS EL BORRADO REALIZADO POR EL DOCENTE:
Título de la sesión: "${sesion.titulo || `Sesión ${numeroSesion}`}"
Objetivo de la sesión: "${sesion.objetivoSesion || ''}"
Fases/Actividades que el docente HA MANTENIDO (${sesion.fases.length} actividades):
${JSON.stringify(sesion.fases, null, 2)}

LISTA NEGRA ESTRICTA (¡JUEGOS TOTALMENTE PROHIBIDOS!):
1. JUEGOS ELIMINADOS POR EL DOCENTE (NUNCA VOLVER A PROPONERLOS):
${JSON.stringify(juegosEliminados || [])}
¡ESTÁ TERMINANTEMENTE PROHIBIDO volver a proponer ninguno de estos juegos eliminados! El docente los ha descartado expresamente.
2. JUEGOS YA PRESENTES EN OTRAS SESIONES DE LA SDA (PROHIBIDO REPETIRLOS):
${JSON.stringify(juegosExistentes || [])}
¡ESTÁ TERMINANTEMENTE PROHIBIDO repetir ningún juego ya utilizado en otras sesiones!

${documentationNotice}

INSTRUCCIONES MANDATORIAS Y VINCULANTES:
1. ESTRUCTURA OBLIGATORIA COMPLETA DE 60 MINUTOS (EXACTAMENTE 6 FASES INDIVIDUALES):
   Toda sesión completa de EF debe constar de EXACTAMENTE 6 FASES (10 min cada una):
   - Fase 1: Calentamiento / Activación Dinámica (10 min) - 1 juego motivante de animación
   - Fase 2: Parte Principal / Reto Motriz 1 (10 min) - Juego individual 1
   - Fase 3: Parte Principal / Reto Motriz 2 (10 min) - Juego individual 2
   - Fase 4: Parte Principal / Reto Motriz 3 (10 min) - Juego individual 3
   - Fase 5: Parte Principal / Reto Motriz 4 (10 min) - Juego individual 4 (o Aplicación / Torneo inclusivo)
   - Fase 6: Vuelta a la Calma / Reflexión y Hábitos (10 min) - 1 juego sensorial o asamblea reflexiva
2. GENERAR JUEGOS TOTALMENTE NUEVOS PARA REEMPLAZAR LOS BORRADOS:
   - Si la sesión actual tiene menos de 6 fases (o la Parte Principal tiene menos de 4 juegos), DEBES CREAR JUEGOS NUEVOS Y FRESCOS para rellenar las fases faltantes hasta completar las 6 fases obligatorias (60 minutos en total).
   - Respeta las actividades válidas que el docente mantuvo y depura su redacción si fuese necesario.
3. ALINEACIÓN CURRICULAR ESTRICTA Y PROGRESIÓN DE DIFICULTAD:
   - CADA NUEVO JUEGO que generes DEBE TRABAJAR DIRECTAMENTE los Saberes Básicos seleccionados (${JSON.stringify(saberesSeleccionados)}) y los Criterios de Evaluación (${JSON.stringify(criteriosSeleccionados)}), adaptado al desarrollo psicomotriz de ${curso}.
   - Respeta el lugar de la Sesión ${numeroSesion} de ${totalSesiones} (S1 diagnóstico/base 1-2, intermedias progresión técnico-táctica 2-4, última sesión desafío global 4-5) y ordena la Parte Principal en dificultad ascendente del Reto Motriz 1 (más sencillo) al Reto Motriz 4 (más complejo/transferencia global).
   - Incluye en CADA fase: "nivelDificultad" (entero 1-5) y "evolucionPedagogica" (1 frase breve de qué variable evoluciona respecto al juego/sesión anterior).
   - Integra la temática "${tematica}" de forma natural, priorizando siempre la utilidad motriz real frente a disfraces forzados.
4. FORMATO DIRECTO Y OPERATIVO ("REGLA DE LOS 15 SEGUNDOS"):
   Cada juego desglosado en:
   - Terreno de juego: Espacio y dimensiones aproximadas (ej. Media pista polideportiva, 20x15m).
   - Roles: Distribución de los alumnos.
   - Desarrollo del juego: Dinámica motriz directa y concisa (2-3 líneas).
   - Normas: 2 viñetas clave (objetivo motor y falta/puntuación).
   - Variaciones: 1 variante rápida de progresión de dificultad.
   - esquemaTactico: Coordenadas tácticas ligeras ("tipoPista", "descripcionCorta", "elementos").
5. JUEGOS CANTADOS / CANCIONES:
   - Desarrollo del juego: SOLO acciones motrices físicas.
   - Letra completa únicamente bajo el epígrafe "🎵 Canción / Letra:". Cero duplicación de versos.

Devuelve un JSON estricto con la estructura de la sesión completa de 6 fases:
{
  "titulo": "${sesion.titulo || `Sesión ${numeroSesion}`}",
  "objetivoSesion": "${sesion.objetivoSesion || `Desarrollo de las habilidades de ${tematica}`}",
  "materialesTotales": ${JSON.stringify(sesion.materialesTotales || ['Conos', 'Petos', 'Pelotas'])},
  "fases": [
    {
      "fase": "Calentamiento / Activación Dinámica",
      "duracionMin": 10,
      "nombreJuego": "...",
      "nivelDificultad": 1,
      "evolucionPedagogica": "Activa el grupo y prepara la motricidad base antes del reto principal.",
      "descripcion": "Terreno de juego: ...\\n\\nRoles: ...\\n\\nDesarrollo del juego: ...\\n\\nNormas: ...\\n\\nVariaciones: ...",
      "materiales": ["..."],
      "esquemaTactico": {
        "tipoPista": "pabellon",
        "descripcionCorta": "...",
        "elementos": [
          { "tipo": "alumno", "x": 25, "y": 55, "color": "#0284c7" },
          { "tipo": "cono", "x": 50, "y": 65, "label": "1" },
          { "tipo": "alumno", "x": 75, "y": 55, "color": "#b91c1c" }
        ]
      }
    }
  ]
}`;

    const response = await callGeminiWithRetry(req, ai, {
      model: 'gemini-flash-latest',
      contents: prompt,
      config: {
        systemInstruction: getSystemInstructionEF(etapa, comunidad),
        temperature: 0.65,
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingBudget: 0 },
      },
    });

    const parsed = safeParseAIJson<any>(response.text, {});
    let fasesRes: any[] = parsed.fases && Array.isArray(parsed.fases) ? parsed.fases : [];

    // Classify phases into Warmup, Cooldown, Main games
    const isWarmup = (f: any) =>
      /calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(f.fase || '') ||
      /calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(f.nombreJuego || '');
    const isCooldown = (f: any) =>
      /vuelta a la calma|cierre|reflexi[oó]n|calma|puesta en com[uú]n|evaluaci[oó]n/i.test(f.fase || '') ||
      /calma|relax|estiramiento|reflexi[oó]n/i.test(f.nombreJuego || '');

    let warmup = fasesRes.find(isWarmup);
    let cooldown = [...fasesRes].reverse().find(isCooldown);
    let mainGames = fasesRes.filter((f: any) => f !== warmup && f !== cooldown);

    // If Gemini did not return a warmup, ensure one
    if (!warmup) {
      warmup = {
        fase: 'Calentamiento / Activación Dinámica',
        duracionMin: 10,
        nombreJuego: `Activación Motriz Dinámica (${tematica})`,
        descripcion: `Terreno de juego:\nPista delimitada 15x15m.\n\nRoles:\nTodo el grupo activo libremente en el espacio.\n\nDesarrollo del juego:\nDesplazamientos variados y movilidad articular activa vinculada a ${tematica} y al contenido ${saberesSeleccionados[0] || 'patrones motores'}.\n\nNormas:\n- Mantener distancia de seguridad activa sin choques.\n- Seguir las consignas docentes de cambio de ritmo.\n\nVariaciones:\n- Desplazamientos en parejas espejo.`,
        materiales: ['Conos'],
        origen: 'ia',
      };
    }

    // If Gemini did not return a cooldown, ensure one
    if (!cooldown) {
      cooldown = {
        fase: 'Vuelta a la Calma / Reflexión y Hábitos',
        duracionMin: 10,
        nombreJuego: 'Calma Sensorial y Diálogo Reflexivo',
        descripcion: `Terreno de juego:\nCírculo central del pabellón sobre colchonetas.\n\nRoles:\nTodo el alumnado sentado en asamblea circular.\n\nDesarrollo del juego:\nEjercicios de respiración diafragmática consciente seguidos de una asamblea de reflexión sobre los aprendizajes motrices de ${tematica}.\n\nNormas:\n- Escucha activa y respeto al turno de palabra.\n- Participación sincera en la autoevaluación.\n\nVariaciones:\n- Autoevaluación rápida con pulgares (arriba / medio / abajo).`,
        materiales: ['Colchonetas'],
        origen: 'ia',
      };
    }

    // Filter out any main game that matches the deleted games blacklist
    const isDeletedName = (name: string) => {
      const norm = (name || '').toLowerCase().replace(/^(juego\s*\d*[:.-]?\s*)/i, '').replace(/\s+/g, ' ').trim();
      return (juegosEliminados || []).some((del: string) => {
        const normDel = del.toLowerCase().replace(/^(juego\s*\d*[:.-]?\s*)/i, '').replace(/\s+/g, ' ').trim();
        return normDel.length > 3 && (norm === normDel || norm.includes(normDel) || normDel.includes(norm));
      });
    };

    mainGames = mainGames.filter((mg: any) => !isDeletedName(mg.nombreJuego));

    // Guarantee AT LEAST 4 main games
    const fallbackMainTitles = [
      `Reto Técnico de ${tematica}: Habilidades Base y Precisión`,
      `Reto Táctico de ${tematica}: Cooperación y Toma de Decisiones`,
      `Desafío Colectivo de ${tematica}: Oposición Inclusiva`,
      `Juego de Aplicación Real de ${tematica}: Situación Global de Desafío`,
    ];

    while (mainGames.length < 4) {
      const nextIdx = mainGames.length + 1;
      const title = fallbackMainTitles[nextIdx - 1] || `Reto Motriz ${nextIdx}: Aplicación de ${tematica}`;
      const saberRef = (saberesSeleccionados && saberesSeleccionados.length > 0)
        ? saberesSeleccionados[(nextIdx - 1) % saberesSeleccionados.length]
        : 'saberes básicos de la unidad';

      mainGames.push({
        fase: `Parte Principal / Reto Motriz ${nextIdx}`,
        duracionMin: 10,
        nombreJuego: title,
        descripcion: `Terreno de juego:\nMedia pista polideportiva (20x15m) delimitada con conos.\n\nRoles:\nEquipos heterogéneos rotativos de 4-5 participantes.\n\nDesarrollo del juego:\nDesafío motriz cooperativo enfocado en ${tematica} y alineado con ${saberRef}, donde los participantes resuelven colectivamente dilemas motrices en progresión de dificultad.\n\nNormas:\n- Participación y pase activo de todos los integrantes del equipo antes de puntuar.\n- Sin eliminaciones: sistema de retos acumulativos o reincorporación inmediata.\n\nVariaciones:\n- Modificar el tamaño del móvil o la distancia de interacción para adaptar el reto.`,
        materiales: ['Balones', 'Petos', 'Conos'],
        origen: 'ia',
        esquemaTactico: {
          tipoPista: 'pabellon',
          descripcionCorta: `Reto motriz ${nextIdx} por subgrupos`,
          elementos: [
            { tipo: 'alumno', x: 25, y: 50, color: '#0284c7' },
            { tipo: 'cono', x: 50, y: 50, label: 'Zona' },
            { tipo: 'alumno', x: 75, y: 50, color: '#b91c1c' },
            { tipo: 'flecha', x: 30, y: 50, x2: 70, y2: 50, curva: 'recta', color: '#0f766e' },
          ],
        },
      });
    }

    // Durations: 10 min each for 1 warmup + 4 main games + 1 cooldown = 60 min
    warmup.duracionMin = 10;
    mainGames.forEach((mg: any, idx: number) => {
      mg.duracionMin = 10;
      mg.fase = `Parte Principal / Reto Motriz ${idx + 1}`;
    });
    cooldown.duracionMin = 10;

    const fullFases = [warmup, ...mainGames, cooldown];
    fullFases.forEach((f: any) => {
      if (f.descripcion) f.descripcion = formatGameDescription(f.descripcion);
    });

    parsed.fases = fullFases;
    if (!parsed.titulo) parsed.titulo = sesion.titulo || `Sesión ${numeroSesion}`;
    if (!parsed.objetivoSesion) parsed.objetivoSesion = sesion.objetivoSesion || `Desarrollo de las habilidades motrices de ${tematica}`;

    res.json({ sesionActualizada: parsed });
  } catch (error: any) {
    console.error('Error enriching full session:', error);
    res.status(500).json({ error: error.message || 'Error al enriquecer y completar la sesión.' });
  }
});

// API: Lectura y Extracción de Archivos Locales (PDF, Word, Excel, TXT)
app.post('/api/parse-local-file', async (req, res) => {
  try {
    const { fileName = '', base64Data = '' } = req.body;
    if (!fileName || !base64Data) {
      return res.status(400).json({ error: 'Faltan parámetros fileName o base64Data' });
    }

    const buffer = Buffer.from(base64Data, 'base64');
    const ext = path.extname(fileName).toLowerCase();
    let extractedText = '';

    if (ext === '.pdf') {
      try {
        if (typeof PDFParseClass === 'function' && PDFParseClass.prototype && PDFParseClass.prototype.getText) {
          const parser = new PDFParseClass({ data: buffer });
          const parsedResult = await parser.getText();
          extractedText = parsedResult?.text || '';
        } else if (typeof PDFParseClass === 'function') {
          const legacyData = await PDFParseClass(buffer);
          extractedText = legacyData?.text || '';
        } else {
          throw new Error('Módulo PDF no disponible.');
        }
      } catch (pdfErr: any) {
        console.warn('Error parseando PDF con PDFParse:', pdfErr?.message || pdfErr);
        // Fallback para streams de texto legibles dentro del PDF
        extractedText = buffer.toString('utf-8').replace(/[^\x20-\x7E\n\r\táéíóúÁÉÍÓÚñÑ]/g, ' ');
      }
    } else if (ext === '.docx' || ext === '.doc') {
      try {
        const result = await mammoth.extractRawText({ buffer });
        extractedText = result.value || '';
      } catch (wordErr) {
        console.error('Error parseando Word:', wordErr);
        extractedText = buffer.toString('utf-8').replace(/[^\x20-\x7E\n\r\táéíóúÁÉÍÓÚñÑ]/g, ' ');
      }
    } else if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
      try {
        const workbook = XLSX.read(buffer, { type: 'buffer' });
        const sheetTexts: string[] = [];
        workbook.SheetNames.forEach((sheetName) => {
          const sheet = workbook.Sheets[sheetName];
          const csv = XLSX.utils.sheet_to_csv(sheet);
          if (csv && csv.trim()) {
            sheetTexts.push(`--- HOJA: ${sheetName} ---\n${csv.trim()}`);
          }
        });
        extractedText = sheetTexts.join('\n\n');
      } catch (excelErr) {
        console.error('Error parseando Excel:', excelErr);
        extractedText = buffer.toString('utf-8');
      }
    } else {
      // Archivo de texto plano / Markdown (.txt, .md, etc.)
      extractedText = buffer.toString('utf-8');
    }

    const cleanText = extractedText.trim();
    if (!cleanText) {
      return res.status(400).json({ error: `No se pudo extraer texto legible del archivo "${fileName}".` });
    }

    res.json({
      success: true,
      fileName,
      charCount: cleanText.length,
      extractedText: cleanText,
    });
  } catch (error: any) {
    console.error('Error en /api/parse-local-file:', error);
    res.status(500).json({ error: error.message || 'Error al procesar el archivo local.' });
  }
});

// API 5: Generar Atención a la Diversidad (Adaptaciones NEAE + Pautas DUA)
app.post('/api/ai/generate-diversity', async (req, res) => {
  try {
    const { neaeSeleccionadas, sdaContext } = req.body;
    const etapa = sdaContext?.etapa || 'Primaria';
    const ai = getGenAIClient();

    const prompt = `Genera la propuesta de Atención a la Diversidad para la Situación de Aprendizaje de Educación Física.
Contexto:
- Título SdA: "${sdaContext?.titulo || 'Educación Física'}"
- Curso: ${sdaContext?.curso || 'Primaria'}
- Temática: ${sdaContext?.tematica || 'Deportes y Juegos'}
- Producto Final: ${sdaContext?.productoFinal || 'Reto motor'}
- Casuísticas / Alumnado NEAE seleccionado: ${JSON.stringify(neaeSeleccionadas || [])}

Instrucciones:
1. Para cada tipo de casuística o alumnado NEAE seleccionado (ej: TDAH, Discapacidad Motora, Discapacidad Visual, Discapacidad Auditiva, TEA, Altas Capacidades, etc.), proporciona adaptaciones prácticas específicas para Educación Física en las áreas de materiales, espacios, reglas y pautas docentes.
2. A continuación, proporciona las Pautas Universales DUA (Diseño Universal para el Aprendizaje) organizadas según las 3 redes DUA (Compromiso, Representación, Acción/Expresión).

Devuelve una respuesta JSON estricta con esta estructura:
{
  "adaptacionesNEAE": [
    {
      "categoria": "Categoría o Casuística NEAE",
      "materialesYEspacio": "Adaptación de materiales y organización espacial",
      "reglasYMetodologia": "Modificaciones en reglas, tiempo y agrupamientos",
      "pautasDocente": "Indicaciones clave para el maestro/a durante las clases"
    }
  ],
  "pautasDUA": [
    {
      "principio": "Pauta I: Proporcionar Múltiples Formas de Compromiso",
      "pautas": ["Estrategia DUA 1", "Estrategia DUA 2", "Estrategia DUA 3"]
    },
    {
      "principio": "Pauta II: Proporcionar Múltiples Formas de Representación",
      "pautas": ["Estrategia DUA 1", "Estrategia DUA 2", "Estrategia DUA 3"]
    },
    {
      "principio": "Pauta III: Proporcionar Múltiples Formas de Acción y Expresión",
      "pautas": ["Estrategia DUA 1", "Estrategia DUA 2", "Estrategia DUA 3"]
    }
  ]
}`;

    const response = await callGeminiWithRetry(req, ai, {
      model: 'gemini-1.5-flash',
      contents: prompt,
      config: {
        systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
        temperature: 0.5,
        responseMimeType: 'application/json',
      },
    });

    const parsed = safeParseAIJson(response.text, {});
    res.json(parsed);
  } catch (error: any) {
    console.error('Error generating diversity:', error);
    res.status(500).json({ error: error.message || 'Error al generar la atención a la diversidad.' });
  }
});

// API 6: Generar Instrumentos de Evaluación Formativa seleccionados por el usuario
app.post('/api/ai/generate-evaluation-tools', async (req, res) => {
  try {
    const { selectedInstrumentTypes, tematica, criteriosSeleccionados, curso, etapa, comunidad } = req.body;
    const ai = getGenAIClient();

    const prompt = `Genera los Instrumentos de Evaluación Formativa seleccionados por el docente para una Situación de Aprendizaje de Educación Física en ${comunidad || 'Andalucía'} (${curso}).
Temática(s): ${tematica}
Criterios de Evaluación seleccionados: ${JSON.stringify(criteriosSeleccionados || [])}
Tipos de Instrumentos a generar obligatoriamente: ${JSON.stringify(selectedInstrumentTypes || [])}

Instrucciones:
Para cada tipo de instrumento solicitado (ej: Lista de Cotejo, Escala de Observación, Diana de Autoevaluación, Cuaderno de Campo / Registro Anecdótico, Coevaluación), genera su descripción, cómo se aplica en clase y una lista de ítems u observaciones específicos alineados directamente con los criterios de evaluación y la temática.

Devuelve una respuesta JSON estricta con el siguiente formato:
[
  {
    "tipo": "Nombre del Instrumento (ej: Lista de Cotejo)",
    "nombre": "Título del instrumento específico",
    "descripcion": "Explicación del objeto de evaluación",
    "aplicacion": "Cuándo y cómo lo aplica el alumnado o docente durante las clases",
    "itemsOIndicadores": [
      "Ítem o indicador de logro 1",
      "Ítem o indicador de logro 2",
      "Ítem o indicador de logro 3",
      "Ítem o indicador de logro 4"
    ]
  }
]`;

    try {
      const response = await callGeminiWithRetry(req, ai, {
        model: 'gemini-1.5-flash',
        contents: prompt,
        config: {
          systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
          temperature: 0.4,
          responseMimeType: 'application/json',
        },
      });

      const parsed = safeParseAIJson(response.text, []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return res.json({ instrumentos: parsed });
      }
    } catch (aiErr) {
      console.warn('[generate-evaluation-tools] Gemini AI error, using fallback tools:', aiErr);
    }

    const requestedTypes = Array.isArray(selectedInstrumentTypes) && selectedInstrumentTypes.length > 0
      ? selectedInstrumentTypes
      : ['Lista de Cotejo / Checklist de Desempeño Motriz'];

    const fallbackTools = requestedTypes.map((type: string) => ({
      tipo: type,
      nombre: `Instrumento: ${type}`,
      descripcion: `Herramienta de evaluación formativa orientada a valorar la consecución de las competencias y habilidades motoras en la temática ${tematica || 'Educación Física'}.`,
      aplicacion: `Aplicable por el docente o alumnado durante el desarrollo de las clases en ${curso || 'Primaria'}.`,
      itemsOIndicadores: [
        'Comprende y respeta las normas de la actividad y fair play',
        'Ejecuta con fluidez y coordinación las habilidades motrices específicas',
        'Coopera activamente y apoya a sus compañeros/as de equipo',
        'Muestra autonomía, esfuerzo y resolución de retos motrices',
      ],
    }));

    res.json({ instrumentos: fallbackTools });
  } catch (error: any) {
    console.error('Error generating evaluation tools:', error);
    res.status(500).json({ error: error.message || 'Error al generar los instrumentos de evaluación.' });
  }
});

// Helper to handle Google Drive / OAuth errors gracefully
function handleDriveError(res: express.Response, error: any, defaultMsg: string) {
  console.error(defaultMsg, error);
  const errStr = String(error?.message || error || '');
  const isAuthError =
    error?.status === 401 ||
    error?.code === 401 ||
    error?.response?.status === 401 ||
    errStr.includes('invalid authentication credentials') ||
    errStr.includes('OAuth 2 access token') ||
    errStr.includes('invalid_grant') ||
    errStr.includes('Unauthenticated') ||
    errStr.includes('Invalid Credentials');

  if (isAuthError) {
    return res.status(401).json({
      error: 'Tu sesión de Google Drive ha caducado o las credenciales no son válidas. Por favor, vuelve a iniciar sesión con tu cuenta de Google.',
    });
  }
  return res.status(500).json({ error: error.message || defaultMsg });
}

// API 7: List Google Drive Folders & Files (Browser Endpoint)
app.post('/api/drive/list', async (req, res) => {
  try {
    const { accessToken, folderId = 'root', search = '' } = req.body;
    if (!accessToken) {
      return res.status(401).json({ error: 'OAuth access token es requerido. Por favor, inicia sesión con Google.' });
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const drive = google.drive({ version: 'v3', auth });

    let query = "trashed = false";
    if (search && search.trim().length > 0) {
      const sanitized = search.trim().replace(/'/g, "\\'");
      query += ` and name contains '${sanitized}'`;
    } else if (folderId) {
      query += ` and '${folderId}' in parents`;
    }

    const response = await drive.files.list({
      q: query,
      fields: 'files(id, name, mimeType, modifiedTime, iconLink, size)',
      pageSize: 50,
      orderBy: 'folder,name',
    });

    const items = (response.data.files || []).map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      isFolder: f.mimeType === 'application/vnd.google-apps.folder',
      modifiedTime: f.modifiedTime,
      iconLink: f.iconLink,
      size: f.size,
    }));

    res.json({ items, folderId });
  } catch (error: any) {
    handleDriveError(res, error, 'Error al listar archivos/carpetas de Google Drive.');
  }
});

// API 7b: List Google Drive Folders (Legacy Compatible)
app.post('/api/drive/folders', async (req, res) => {
  try {
    const { accessToken } = req.body;
    if (!accessToken) {
      return res.status(401).json({ error: 'OAuth access token es requerido.' });
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const drive = google.drive({ version: 'v3', auth });

    const response = await drive.files.list({
      q: "mimeType='application/vnd.google-apps.folder' and trashed=false",
      fields: 'files(id, name)',
      pageSize: 50,
      orderBy: 'name',
    });

    res.json({ folders: response.data.files || [] });
  } catch (error: any) {
    handleDriveError(res, error, 'Error al listar las carpetas de Google Drive.');
  }
});

// API 8: Read files in a Google Drive folder
app.post('/api/drive/read-folder', async (req, res) => {
  try {
    const { accessToken, folderId } = req.body;
    if (!accessToken || !folderId) {
      return res.status(400).json({ error: 'accessToken y folderId son requeridos.' });
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const drive = google.drive({ version: 'v3', auth });
    const docs = google.docs({ version: 'v1', auth });

    // List files inside the folder
    const filesRes = await drive.files.list({
      q: `'${folderId}' in parents and trashed=false`,
      fields: 'files(id, name, mimeType)',
      pageSize: 20,
    });

    const files = filesRes.data.files || [];
    let aggregatedText = '';

    for (const file of files) {
      try {
        if (file.mimeType === 'application/vnd.google-apps.document' && file.id) {
          // Read Google Doc content
          const docRes = await docs.documents.get({ documentId: file.id });
          const content = docRes.data.body?.content || [];
          let docText = '';
          content.forEach((block) => {
            if (block.paragraph) {
              block.paragraph.elements?.forEach((el) => {
                if (el.textRun?.content) docText += el.textRun.content;
              });
            }
          });
          aggregatedText += `\n--- ARCHIVO: ${file.name} ---\n${docText}\n`;
        } else if (file.mimeType === 'text/plain' && file.id) {
          // Export text plain
          const textRes = await drive.files.get({ fileId: file.id, alt: 'media' }, { responseType: 'text' });
          aggregatedText += `\n--- ARCHIVO: ${file.name} ---\n${textRes.data}\n`;
        } else if (file.id) {
          // Attempt export for other drive docs
          try {
            const expRes = await drive.files.export({ fileId: file.id, mimeType: 'text/plain' }, { responseType: 'text' });
            aggregatedText += `\n--- ARCHIVO: ${file.name} ---\n${expRes.data}\n`;
          } catch (e) {
            aggregatedText += `\n--- ARCHIVO: ${file.name} (tipo: ${file.mimeType}) ---\n`;
          }
        }
      } catch (fErr) {
        console.warn(`Could not read file ${file.name}:`, fErr);
      }
    }

    res.json({
      fileCount: files.length,
      files: files.map((f) => ({ id: f.id, name: f.name })),
      documentationText: aggregatedText.trim(),
    });
  } catch (error: any) {
    handleDriveError(res, error, 'Error al leer la carpeta de Google Drive.');
  }
});

// API 8b: Read multiple selected folders & individual documents from Google Drive
app.post('/api/drive/read-selected', async (req, res) => {
  try {
    const { accessToken, folderIds = [], fileIds = [] } = req.body;
    if (!accessToken) {
      return res.status(401).json({ error: 'OAuth access token es requerido.' });
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const drive = google.drive({ version: 'v3', auth });
    const docs = google.docs({ version: 'v1', auth });

    let aggregatedText = '';
    const readFilesList: { id: string; name: string }[] = [];

    // Helper to read single file
    const readFileContent = async (fileId: string, fileName?: string, mimeType?: string) => {
      try {
        let name = fileName;
        let type = mimeType;
        if (!name || !type) {
          const meta = await drive.files.get({ fileId, fields: 'id, name, mimeType' });
          name = meta.data.name || 'Archivo Sin Nombre';
          type = meta.data.mimeType || '';
        }

        readFilesList.push({ id: fileId, name: name || 'Documento Drive' });

        if (type === 'application/vnd.google-apps.document') {
          const docRes = await docs.documents.get({ documentId: fileId });
          const content = docRes.data.body?.content || [];
          let text = '';
          content.forEach((block) => {
            if (block.paragraph) {
              block.paragraph.elements?.forEach((el) => {
                if (el.textRun?.content) text += el.textRun.content;
              });
            }
          });
          aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n${text}\n`;
        } else if (type === 'application/pdf' || (name && name.toLowerCase().endsWith('.pdf'))) {
          try {
            const pdfRes = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
            const pdfBuf = Buffer.from(pdfRes.data as ArrayBuffer);
            let pdfText = '';
            if (typeof PDFParseClass === 'function' && PDFParseClass.prototype && PDFParseClass.prototype.getText) {
              const parser = new PDFParseClass({ data: pdfBuf });
              const parsedResult = await parser.getText();
              pdfText = parsedResult?.text || '';
            } else if (typeof PDFParseClass === 'function') {
              const legacyData = await PDFParseClass(pdfBuf);
              pdfText = legacyData?.text || '';
            }
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n${pdfText}\n`;
          } catch (pdfErr) {
            console.warn(`Could not parse PDF ${name} from Drive:`, pdfErr);
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n`;
          }
        } else if (type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || (name && name.toLowerCase().endsWith('.docx'))) {
          try {
            const docxRes = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
            const docxData = await mammoth.extractRawText({ buffer: Buffer.from(docxRes.data as ArrayBuffer) });
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n${docxData.value}\n`;
          } catch (docxErr) {
            console.warn(`Could not parse Word ${name} from Drive:`, docxErr);
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n`;
          }
        } else if (type === 'text/plain') {
          const textRes = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'text' });
          aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n${textRes.data}\n`;
        } else {
          try {
            const expRes = await drive.files.export({ fileId, mimeType: 'text/plain' }, { responseType: 'text' });
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} ---\n${expRes.data}\n`;
          } catch {
            aggregatedText += `\n--- ARCHIVO / FUENTE: ${name} (tipo: ${type}) ---\n`;
          }
        }
      } catch (err) {
        console.warn(`Could not read file ${fileId}:`, err);
      }
    };

    // 1. Read files inside selected folders (prioritizing topic matches)
    for (const fId of folderIds) {
      try {
        const folderMeta = await drive.files.get({ fileId: fId, fields: 'id, name' });
        const filesInFolder = await drive.files.list({
          q: `'${fId}' in parents and trashed=false`,
          fields: 'files(id, name, mimeType)',
          pageSize: 40,
        });
        const items = (filesInFolder.data.files || []).filter(
          (item) => item.id && item.mimeType !== 'application/vnd.google-apps.folder'
        );

        // Sort items so those matching key topics (parkour, equilibrio, saltos, etc.) are prioritized at the top
        const priorityKeywords = ['parkour', 'equilibrio', 'salto', 'desplazamiento', 'deporte', 'atletismo', 'baloncesto', 'fútbol', 'juego', 'ficha', 'unidad'];
        items.sort((a, b) => {
          const aName = (a.name || '').toLowerCase();
          const bName = (b.name || '').toLowerCase();
          const aPriority = priorityKeywords.some((kw) => aName.includes(kw)) ? 1 : 0;
          const bPriority = priorityKeywords.some((kw) => bName.includes(kw)) ? 1 : 0;
          return bPriority - aPriority;
        });

        for (const item of items) {
          if (item.id) {
            await readFileContent(item.id, `[Carpeta ${folderMeta.data.name}] ${item.name}`, item.mimeType);
          }
        }
      } catch (fErr) {
        console.warn(`Error scanning folder ${fId}:`, fErr);
      }
    }

    // 2. Read individual selected files
    for (const fileId of fileIds) {
      await readFileContent(fileId);
    }

    res.json({
      fileCount: readFilesList.length,
      sourceFiles: readFilesList.map((f) => f.name),
      documentationText: aggregatedText.trim(),
    });
  } catch (error: any) {
    handleDriveError(res, error, 'Error al procesar la selección de Google Drive.');
  }
});

// API 9: Create Google Doc directly in user's Drive
app.post('/api/docs/create-doc', async (req, res) => {
  try {
    const { accessToken, sda } = req.body;
    if (!accessToken) {
      return res.status(401).json({ error: 'OAuth access token es requerido.' });
    }
    if (!sda || !sda.titulo) {
      return res.status(400).json({ error: 'Datos de la SdA requeridos.' });
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const docs = google.docs({ version: 'v1', auth });

    // 1. Create document
    const createRes = await docs.documents.create({
      requestBody: {
        title: `SdA EF - ${sda.titulo} (${sda.curso})`,
      },
    });

    const documentId = createRes.data.documentId;
    if (!documentId) {
      throw new Error('No se pudo obtener la ID del documento creado.');
    }

    // Format full SdA text and build formatting requests for Google Docs API
    interface TextSegment {
      text: string;
      style?: 'title' | 'heading1' | 'heading2' | 'boldLabel';
    }

    const segments: TextSegment[] = [];

    segments.push({ text: `SITUACIÓN DE APRENDIZAJE: ${(sda.titulo || 'EDUCACIÓN FÍSICA').toUpperCase()}\n`, style: 'title' });
    segments.push({ text: `Curso: ${sda.curso} (${sda.ciclo}) | Trimestre: ${sda.trimestre} | Nº Sesiones: ${sda.numSesiones}\n`, style: 'boldLabel' });
    segments.push({ text: `Temáticas: ${sda.tematica}\n\n`, style: 'boldLabel' });

    // 1. Justificación y Temática de la SdA
    segments.push({ text: `1. JUSTIFICACIÓN Y TEMÁTICA DE LA SdA\n`, style: 'heading1' });
    segments.push({ text: `${sda.justificacion || 'Sin justificación.'}\n\n` });

    // 2. Elementos Curriculares y Matriz de Relación
    const normativaText = `(${sda.comunidad ? sda.comunidad.toUpperCase() : 'LOMLOE'})`;
    segments.push({ text: `2. ELEMENTOS CURRICULARES Y MATRIZ DE RELACIÓN ${normativaText}\n`, style: 'heading1' });
    segments.push({ text: `Competencias Específicas: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.competenciasSeleccionadas || []).join(', ')}\n` });
    segments.push({ text: `Criterios de Evaluación: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.criteriosSeleccionados || []).join(', ')}\n` });
    segments.push({ text: `Saberes Básicos: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.saberesSeleccionados || []).join(', ')}\n\n` });

    // 3. Metodología y Modelos Pedagógicos
    segments.push({ text: `3. METODOLOGÍA Y MODELOS PEDAGÓGICOS\n`, style: 'heading1' });
    segments.push({ text: `Metodología Activa: `, style: 'boldLabel' });
    segments.push({ text: `${sda.metodologiaActiva || 'Metodología Activa y Vivencial'}\n` });
    segments.push({ text: `Modelo de Estructura de Sesión: `, style: 'boldLabel' });
    segments.push({ text: `${sda.modeloEstructura || 'Estructura Cronométrica de 60 min'}\n\n` });

    // 4. Desarrollo de las Sesiones de Trabajo
    segments.push({ text: `4. DESARROLLO DE LAS SESIONES DE TRABAJO (60 MINUTOS)\n`, style: 'heading1' });
    (sda.sesiones || []).forEach((ses: any, idx: number) => {
      segments.push({ text: `--- SESIÓN ${idx + 1}: ${ses.titulo} ---\n`, style: 'heading2' });
      segments.push({ text: `Objetivo: `, style: 'boldLabel' });
      segments.push({ text: `${ses.objetivoSesion || 'Desarrollo motriz y actitudinal'}\n` });
      segments.push({ text: `Materiales: `, style: 'boldLabel' });
      segments.push({ text: `${(ses.materialesTotales || []).join(', ')}\n` });

      (ses.fases || []).forEach((f: any) => {
        segments.push({ text: `  * [${f.fase} - ${f.duracionMin} min] `, style: 'boldLabel' });
        segments.push({ text: `${f.nombreJuego}\n`, style: 'boldLabel' });
        segments.push({ text: `    Descripción: `, style: 'boldLabel' });
        segments.push({ text: `${f.descripcion}\n` });
      });
      segments.push({ text: `\n` });
    });

    // 5. Producto Final y Reto Motor Colectivo
    segments.push({ text: `5. PRODUCTO FINAL Y RETO MOTOR COLECTIVO\n`, style: 'heading1' });
    segments.push({ text: `${sda.productoFinal || 'Sin definir.'}\n\n` });

    // 6. Atención a la Diversidad
    segments.push({ text: `6. ATENCIÓN A LA DIVERSIDAD (MARCO DUA Y ADAPTACIONES NEAE)\n`, style: 'heading1' });
    if (sda.adaptacionesNEAE && sda.adaptacionesNEAE.length > 0) {
      sda.adaptacionesNEAE.forEach((a: any) => {
        segments.push({ text: `* Adaptación NEAE [${a.categoria}]:\n`, style: 'boldLabel' });
        segments.push({ text: `  Materiales y Espacio: ${a.materialesYEspacio}\n` });
        segments.push({ text: `  Reglas y Metodología: ${a.reglasYMetodologia}\n` });
        segments.push({ text: `  Pautas Docente: ${a.pautasDocente}\n` });
      });
    }
    if (sda.pautasDUAGlobales && sda.pautasDUAGlobales.length > 0) {
      sda.pautasDUAGlobales.forEach((d: any) => {
        const titleStr = typeof d === 'string' ? d : d.principio;
        segments.push({ text: `* ${titleStr}:\n`, style: 'boldLabel' });
        if (typeof d !== 'string' && Array.isArray(d.pautas)) {
          d.pautas.forEach((p: string) => {
            segments.push({ text: `  - ${p}\n` });
          });
        }
      });
    }
    segments.push({ text: `\n` });

    // 7. Evaluación Inicial y Diagnóstica (Herramientas formativas)
    segments.push({ text: `7. EVALUACIÓN INICIAL Y DIAGNÓSTICA (HERRAMIENTAS FORMATIVAS)\n`, style: 'heading1' });
    segments.push({ text: `Estrategia Diagnóstica Inicial: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.evaluacionInicial || 'Diagnóstica inicial de capacidades motrices y nivel competencial de partida.').replace(/\bCOMING\b|\bCOMING\s+SOON\b/gi, '').trim()}\n` });
    if (sda.instrumentosEvaluacion && sda.instrumentosEvaluacion.length > 0) {
      sda.instrumentosEvaluacion.forEach((inst: any) => {
        segments.push({ text: `* Instrumento [${inst.tipo || inst.nombre}]: `, style: 'boldLabel' });
        segments.push({ text: `${inst.descripcion} (Aplicación: ${inst.aplicacion})\n` });
      });
    }
    segments.push({ text: `\n` });

    // 8. Conexiones Interdisciplinares
    segments.push({ text: `8. CONEXIONES INTERDISCIPLINARES\n`, style: 'heading1' });
    segments.push({ text: `* Matemáticas: Conteo de puntos, distancias y tiempos, orientación geométrica y estadísticas.\n` });
    segments.push({ text: `* Lengua Castellana: Comprensión de reglamentos, vocabulario motriz específico y asambleas reflexivas.\n` });
    segments.push({ text: `* Conocimiento del Medio: Frecuencia cardíaca/respiratoria, higiene corporal, salud activa y respeto ambiental.\n` });
    segments.push({ text: `* Educación Artística: Expresión corporal, ritmo, coordinación colectiva y diseño de retos.\n` });
    segments.push({ text: `* Competencia Digital: Análisis audiovisual y formularios interactivos de coevaluación.\n\n` });

    // 9. Recursos Didácticos, Instalaciones y Materiales
    segments.push({ text: `9. RECURSOS DIDÁCTICOS, INSTALACIONES Y MATERIALES\n`, style: 'heading1' });
    segments.push({ text: `* Instalaciones y Espacios: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.recursosEspaciales && sda.recursosEspaciales.length > 0) ? sda.recursosEspaciales.join(' • ') : 'Pistas polideportivas y gimnasio cubierto'}\n` });
    segments.push({ text: `* Materiales Escolares y Deportivos: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.recursosMateriales && sda.recursosMateriales.length > 0) ? sda.recursosMateriales.join(' • ') : 'Material convencional y alternativo de EF'}\n` });
    segments.push({ text: `* Recursos Didácticos y Curriculares: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.recursosCurriculares && sda.recursosCurriculares.length > 0) ? sda.recursosCurriculares.join(' • ') : 'Tarjetas DUA y dianas de evaluación'}\n` });
    segments.push({ text: `* Recursos Complementarios: `, style: 'boldLabel' });
    segments.push({ text: `${(sda.recursosExternos && sda.recursosExternos.length > 0) ? sda.recursosExternos.join(' • ') : 'Altavoz Bluetooth y cronómetro'}\n\n` });

    // Build single text string and formatting ranges
    let fullContent = '';
    const formattingRequests: any[] = [];

    let currentIndex = 1; // Google Docs indices start at 1
    for (const seg of segments) {
      const segText = seg.text;
      const startIndex = currentIndex;
      fullContent += segText;
      currentIndex += segText.length;
      const endIndex = currentIndex;

      if (seg.style === 'title') {
        formattingRequests.push({
          updateTextStyle: {
            range: { startIndex, endIndex },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 18, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.04, green: 0.13, blue: 0.25 } } }, // Navy #0A2240
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      } else if (seg.style === 'heading1') {
        formattingRequests.push({
          updateTextStyle: {
            range: { startIndex, endIndex },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 13, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.04, green: 0.13, blue: 0.25 } } }, // Navy #0A2240
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      } else if (seg.style === 'heading2') {
        formattingRequests.push({
          updateTextStyle: {
            range: { startIndex, endIndex },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 11, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.91, green: 0.36, blue: 0.02 } } }, // Orange #E85D04
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      } else if (seg.style === 'boldLabel') {
        formattingRequests.push({
          updateTextStyle: {
            range: { startIndex, endIndex },
            textStyle: {
              bold: true,
            },
            fields: 'bold',
          },
        });
      }
    }

    // Apply JUSTIFIED paragraph alignment to full document
    formattingRequests.unshift({
      updateParagraphStyle: {
        range: { startIndex: 1, endIndex: currentIndex },
        paragraphStyle: {
          alignment: 'JUSTIFIED',
          lineSpacing: 115,
        },
        fields: 'alignment,lineSpacing',
      },
    });

    // Insert content and apply styling
    await docs.documents.batchUpdate({
      documentId,
      requestBody: {
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: fullContent,
            },
          },
          ...formattingRequests,
        ],
      },
    });

    const docUrl = `https://docs.google.com/document/d/${documentId}/edit`;
    res.json({ docId: documentId, docUrl });
  } catch (error: any) {
    handleDriveError(res, error, 'Error al crear el documento en Google Docs.');
  }
});

// API: Generar Estrategia de Evaluación Inicial / Diagnóstica
app.post('/api/ai/generate-initial-eval', async (req, res) => {
  try {
    const { tematica, curso, criteriosSeleccionados, etapa } = req.body;

    const ai = getGenAIClient();
    const prompt = `Redacta una estrategia de Evaluación Inicial / Diagnóstica para una Situación de Aprendizaje de Educación Física en Primaria (${curso}):
Temática: "${tematica || 'Educación Física'}"
Criterios de Evaluación: ${JSON.stringify(criteriosSeleccionados || [])}

Escribe entre 80 y 150 palabras explicando:
- Una prueba inicial o juego diagnóstico para valorar las competencias y contenidos previos del alumnado.
- Qué indicadores clave observará el docente durante la primera sesión.
- Cómo se registrarán de forma ágil las necesidades y niveles de partida del alumnado.`;

    const response = await callGeminiWithRetry(req, ai, {
      model: 'gemini-1.5-flash',
      contents: prompt,
      config: {
        systemInstruction: getSystemInstructionEF(etapa, req.body.comunidad),
        temperature: 0.7,
      },
    });

    res.json({ evaluacionInicial: response.text?.trim() || '' });
  } catch (error: any) {
    console.error('Error generating initial evaluation:', error);
    res.status(500).json({ error: error.message || 'Error al generar la evaluación inicial con IA.' });
  }
});

// SdA Persistence Cloud Endpoints (Server-side Firestore fallback & safety)
app.post('/api/user/save-sda', async (req, res) => {
  try {
    const { email, sda } = req.body;
    if (!email || !sda || !sda.id) {
      return res.status(400).json({ error: 'Faltan parámetros obligatorios (email, sda, sda.id).' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    // Sanitize any undefined values from the object for Firestore compatibility
    const cleanSda = JSON.parse(JSON.stringify(sda));
    const sdaDocRef = doc(db, 'users', cleanEmail, 'user_sdas', String(cleanSda.id));
    await setDoc(sdaDocRef, cleanSda, { merge: true });
    return res.json({ success: true, id: cleanSda.id });
  } catch (error: any) {
    console.error('Error saving SdA on server Firestore:', error);
    return res.status(500).json({ error: error.message || 'Error al guardar SdA en el servidor.' });
  }
});

app.post('/api/user/delete-sda', async (req, res) => {
  try {
    const { email, id } = req.body;
    if (!email || !id) {
      return res.status(400).json({ error: 'Faltan parámetros obligatorios (email, id).' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const sdaDocRef = doc(db, 'users', cleanEmail, 'user_sdas', String(id));
    await deleteDoc(sdaDocRef);
    return res.json({ success: true, id });
  } catch (error: any) {
    console.error('Error deleting SdA on server Firestore:', error);
    return res.status(500).json({ error: error.message || 'Error al eliminar SdA en el servidor.' });
  }
});

app.get('/api/user/sdas', async (req, res) => {
  try {
    const email = req.query.email;
    if (!email) {
      return res.status(400).json({ error: 'Falta el parámetro email.' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const sdasRef = collection(db, 'users', cleanEmail, 'user_sdas');
    const snap = await getDocs(sdasRef);
    const sdas = snap.docs.map(d => d.data());
    return res.json({ sdas });
  } catch (error: any) {
    console.error('Error fetching SdAs from server Firestore:', error);
    return res.status(500).json({ error: error.message || 'Error al obtener SdAs del servidor.' });
  }
});

// Función de detección de navegador para renderizado de PDF en alta fidelidad
function getBrowserExecutablePath(): string | null {
  // En Render o entornos cloud con 512MB RAM, no ejecutar navegadores headless pesados
  // que disparen OOM killer o abortos nativos SIGABRT (134). La exportación se procesa en el cliente.
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    return null;
  }
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome-stable',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

// Endpoint directo de exportación de PDF de alta fidelidad sin diálogos de impresión
app.post('/api/export/pdf', async (req, res) => {
  try {
    const { html, title } = req.body;
    if (!html) {
      return res.status(400).json({ error: 'Falta el contenido HTML a exportar.' });
    }

    const browserPath = getBrowserExecutablePath();
    if (!browserPath) {
      return res.status(503).json({ error: 'Motor de servidor no disponible para PDF. Se utilizará el motor cliente.' });
    }

    const cleanTitle = (title || 'Situacion_de_Aprendizaje_EF')
      .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]/g, '_')
      .replace(/_+/g, '_');

    const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const tempHtmlPath = path.join(os.tmpdir(), `sda_${uniqueId}.html`);
    const tempPdfPath = path.join(os.tmpdir(), `sda_${uniqueId}.pdf`);
    const tempUserDataDir = path.join(os.tmpdir(), `sda_chrome_ud_${uniqueId}`);

    const fullHtml = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>${title || 'Situación de Aprendizaje'}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 10mm;
    }
    *, *:before, *:after {
      box-sizing: border-box;
    }
    body {
      font-family: Arial, sans-serif;
      margin: 0;
      padding: 0;
      color: #1e293b;
      background-color: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      page-break-inside: auto;
    }
    tr, .avoid-break, .session-start-block {
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }
    thead, th, h1, h2, h3, h4, .section-header {
      page-break-inside: avoid !important;
      break-inside: avoid !important;
      page-break-after: avoid !important;
      break-after: avoid !important;
    }
  </style>
</head>
<body>
  ${html}
</body>
</html>`;

    fs.writeFileSync(tempHtmlPath, fullHtml, 'utf-8');

    await new Promise<void>((resolve, reject) => {
      execFile(
        browserPath,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--single-process',
          '--no-zygote',
          '--no-pdf-header-footer',
          `--user-data-dir=${tempUserDataDir}`,
          `--print-to-pdf=${tempPdfPath}`,
          tempHtmlPath,
        ],
        { timeout: 30000 },
        (err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        }
      );
    });

    if (!fs.existsSync(tempPdfPath)) {
      throw new Error('El archivo PDF no fue generado por el motor de renderizado.');
    }

    const pdfBuffer = fs.readFileSync(tempPdfPath);

    // Limpieza de ficheros temporales
    try {
      if (fs.existsSync(tempHtmlPath)) fs.unlinkSync(tempHtmlPath);
      if (fs.existsSync(tempPdfPath)) fs.unlinkSync(tempPdfPath);
      if (fs.existsSync(tempUserDataDir)) fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    } catch (e) {
      console.warn('Error limpiando archivos temporales de PDF:', e);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="SdA_${cleanTitle}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (error: any) {
    console.error('Error generando PDF en el servidor:', error);
    return res.status(500).json({ error: error.message || 'Error interno generando el PDF.' });
  }
});

// Boot server and Vite middleware
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`Servidor SdA Educación Física corriendo en http://localhost:${PORT}`);
  });
}

startServer();
