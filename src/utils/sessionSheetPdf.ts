import { jsPDF } from 'jspdf';
// @ts-ignore
import html2canvas from 'html2canvas';
import { SesionTrabajo, ActividadEnSesion } from '../types';

export interface SdaInfoForSheet {
  titulo?: string;
  tematica?: string;
  curso?: string;
  ciclo?: string;
  etapa?: string;
  comunidad?: string;
  trimestre?: string;
  numSesiones?: number;
}

const SHEET_WIDTH_PX = 740;
const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X_MM = 5;
const MARGIN_TOP_MM = 5;
const MARGIN_BOTTOM_MM = 5;
const PRINTABLE_W_MM = A4_WIDTH_MM - MARGIN_X_MM * 2; // 200 mm
const PRINTABLE_H_MM = A4_HEIGHT_MM - MARGIN_TOP_MM - MARGIN_BOTTOM_MM; // 287 mm
// Altura máxima objetivo en px para llenar el A4 sin perder nitidez ni desbordar
const TARGET_PAGE_HEIGHT_PX = Math.floor(SHEET_WIDTH_PX * (PRINTABLE_H_MM / PRINTABLE_W_MM)) - 12; // ~1049 px

/**
 * Escapa caracteres HTML especiales para evitar roturas de maquetación en PDF.
 */
function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Parsea la descripción de un juego para extraer sus elementos operativos
 * garantizando que NUNCA se corte ni se trunque texto.
 */
export function extractCompactGameParts(act: ActividadEnSesion) {
  const raw = (act.descripcion || '').trim();

  const secLines: { [key: string]: string[] } = {
    terreno: [],
    roles: [],
    desarrollo: [],
    normas: [],
    variante: [],
    cancion: [],
    general: [],
  };

  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  let currentSec = 'general';

  for (const line of lines) {
    if (/^(?:1\.)?\s*(?:Terreno(?:\s*de\s*juego)?|ORGANIZACI[OÓ]N\s*ESPACIAL)/i.test(line)) {
      currentSec = 'terreno';
      const part = line.replace(/^(?:1\.)?\s*(?:Terreno(?:\s*de\s*juego)?|ORGANIZACI[OÓ]N\s*ESPACIAL):?\s*/i, '').trim();
      if (part) secLines.terreno.push(part);
    } else if (/^(?:2\.)?\s*(?:Roles(?:\s*del\s*alumnado|\s*activos)?|ROLES)/i.test(line)) {
      currentSec = 'roles';
      const part = line.replace(/^(?:2\.)?\s*(?:Roles(?:\s*del\s*alumnado|\s*activos)?|ROLES):?\s*/i, '').trim();
      if (part) secLines.roles.push(part);
    } else if (/^(?:3\.)?\s*(?:Desarrollo(?:\s*del\s*juego)?|DESARROLLO\s*PASO|Secuencia)/i.test(line)) {
      currentSec = 'desarrollo';
      const part = line.replace(/^(?:3\.)?\s*(?:Desarrollo(?:\s*del\s*juego)?|DESARROLLO\s*PASO|Secuencia):?\s*/i, '').trim();
      if (part) secLines.desarrollo.push(part);
    } else if (/^(?:4\.)?\s*(?:Normas(?:\s*y\s*reglas|\s*claras)?|Reglas)/i.test(line)) {
      currentSec = 'normas';
      const part = line.replace(/^(?:4\.)?\s*(?:Normas(?:\s*y\s*reglas|\s*claras)?|Reglas):?\s*/i, '').trim();
      if (part) secLines.normas.push(part);
    } else if (/^(?:5\.)?\s*(?:Variaci(?:ones|ón)|Variantes|VARIACIONES)/i.test(line)) {
      currentSec = 'variante';
      const part = line.replace(/^(?:5\.)?\s*(?:Variaci(?:ones|ón|entes)|VARIACIONES)?:?\s*/i, '').trim();
      if (part) secLines.variante.push(part);
    } else if (/^(?:🎵\s*)?(?:Canci[oó]n|Letra|Retah[ií]la)/i.test(line)) {
      currentSec = 'cancion';
      const part = line.replace(/^(?:🎵\s*)?(?:Canci[oó]n|Letra|Retah[ií]la):?\s*/i, '').trim();
      if (part) secLines.cancion.push(part);
    } else {
      secLines[currentSec].push(line);
    }
  }

  let desarrollo = secLines.desarrollo.join(' ').trim();
  if (!desarrollo && secLines.general.length > 0) {
    desarrollo = secLines.general.join(' ').trim();
  } else if (secLines.general.length > 0 && !desarrollo.includes(secLines.general[0])) {
    desarrollo = `${secLines.general.join(' ')} ${desarrollo}`.trim();
  }

  if (!desarrollo && raw) {
    desarrollo = raw;
  }

  const organizacion = secLines.terreno.join(' ').trim();
  const roles = secLines.roles.join(' ').trim();
  const normas = secLines.normas.map((n) => n.replace(/^[-*•]\s*/, '')).join(' • ').trim();
  const variante = secLines.variante.map((v) => v.replace(/^[-*•]\s*/, '')).join(' • ').trim();
  let cancion = secLines.cancion.join('\n').trim();

  if (!cancion) {
    const songMatch = desarrollo.match(/(?:🎵\s*)?(?:Canci[oó]n|Letra|Retah[ií]la):?\s*["“]([^"”]+)["”]/i);
    if (songMatch) {
      cancion = songMatch[1].trim();
    }
  }

  if (cancion) {
    desarrollo = desarrollo.replace(/(?:🎵\s*)?(?:Canci[oó]n|Letra|Retah[ií]la):?\s*["“][^"”]+["”]/gi, '').trim();
    desarrollo = desarrollo.replace(/(?:🎵\s*)?(?:Canci[oó]n|Letra|Retah[ií]la):?[^\n.]*(?:\.|$)/gi, '').trim();
  }

  return {
    nombre: (act.nombreJuego || act.fase || 'Actividad').trim(),
    duracion: act.duracionMin || 10,
    fase: act.fase || '',
    organizacion: organizacion || 'Espacio delimitado de pista polideportiva',
    roles,
    desarrollo,
    normas,
    variante,
    cancion,
    materiales: Array.isArray(act.materiales) ? act.materiales.filter(Boolean) : [],
    nivelDificultad: typeof act.nivelDificultad === 'number' ? Math.min(5, Math.max(1, Math.round(act.nivelDificultad))) : undefined,
  };
}

/**
 * Tamaño de fuente adaptativo para que los títulos largos se vean limpios en 1-2 líneas.
 */
function getAdaptiveTitleFontSize(title: string, isFullWidth: boolean, scale: number): string {
  const len = title.length;
  let base: number;
  if (isFullWidth) {
    if (len <= 44) base = 10.2;
    else if (len <= 64) base = 9.4;
    else base = 8.6;
  } else {
    if (len <= 24) base = 9.9;
    else if (len <= 35) base = 9.0;
    else if (len <= 48) base = 8.2;
    else base = 7.6;
  }
  return `${Math.max(7.0, base * scale).toFixed(2)}px`;
}

/**
 * Tamaño de fuente adaptativo para cajas de materiales según longitud.
 */
function getAdaptiveMaterialsFontSize(text: string, isFullWidth: boolean, scale: number): string {
  const len = text.length;
  let base: number;
  if (isFullWidth) {
    if (len <= 85) base = 8.0;
    else if (len <= 135) base = 7.4;
    else if (len <= 190) base = 6.9;
    else base = 6.4;
  } else {
    if (len <= 45) base = 7.5;
    else if (len <= 80) base = 7.0;
    else base = 6.4;
  }
  return `${Math.max(6.0, base * scale).toFixed(2)}px`;
}

/**
 * Escala de densidad inicial basada en la extensión de la sesión.
 */
function getDensityScale(sesion: SesionTrabajo): number {
  const totalChars = sesion.fases.reduce((acc, f) => {
    return acc + (f.nombreJuego?.length || 0) + (f.descripcion?.length || 0) + (f.materiales || []).join(', ').length;
  }, 0);
  const numFases = sesion.fases.length;

  if (totalChars > 3400 || numFases > 6) return 0.88;
  if (totalChars > 2650) return 0.93;
  if (totalChars > 2000) return 0.97;
  return 1.0;
}

/**
 * Badge pill 100% compatible con html2canvas (padding generoso y centrado por tabla,
 * sin clipping lateral ni vertical).
 */
function renderPillCell(
  label: string,
  bgColor: string,
  textColor: string = '#ffffff',
  fontSizePx: number = 7.6,
  borderColor?: string,
  align: 'left' | 'right' = 'left'
): string {
  const borderCss = borderColor ? `border: 1px solid ${borderColor};` : '';
  const marginAuto = align === 'right' ? 'margin-left: auto; margin-right: 0;' : 'margin-left: 0; margin-right: auto;';
  return `
    <table cellpadding="0" cellspacing="0" border="0" style="border-collapse: separate; border-spacing: 0; ${marginAuto} display: table;">
      <tr>
        <td style="background: ${bgColor}; color: ${textColor}; ${borderCss} border-radius: 4px; padding: 3.5px 9px 4.5px 9px; font-size: ${fontSizePx.toFixed(2)}px; font-weight: bold; line-height: 1.2; text-align: center; vertical-align: middle; white-space: nowrap; text-transform: uppercase; letter-spacing: 0.25px;">
          ${escapeHtml(label)}
        </td>
      </tr>
    </table>
  `;
}

/**
 * Construye las páginas HTML independientes de una sesión:
 * - [0] Folio principal de 1 cara A4 (sesión completa)
 * - [1] (Opcional) Folio anexo con cancionero si la sesión contiene canciones
 */
function renderSessionSheetPages(
  sesion: SesionTrabajo,
  sdaInfo: SdaInfoForSheet,
  sesionIdx: number = 0,
  totalSesiones: number = 6,
  overrideScale?: number
): string[] {
  const scale = overrideScale ?? getDensityScale(sesion);
  const numSes = sesion.numeroSesion || sesionIdx + 1;
  const titSesRaw = (sesion.titulo || `Sesión ${numSes}`).replace(/^Sesión\s*\d+:\s*/i, '').toUpperCase();
  const sdaTitle = sdaInfo.titulo || sdaInfo.tematica || 'SdA Educación Física';
  const curso = sdaInfo.curso || 'Educación Primaria';

  const matTotales = Array.isArray(sesion.materialesTotales) && sesion.materialesTotales.length > 0
    ? sesion.materialesTotales.join(', ')
    : 'Material convencional de EF (conos, petos, balones)';

  const headerTitleLen = titSesRaw.length + 18;
  const headerTitleFont = headerTitleLen <= 52 ? 10.2 : headerTitleLen <= 72 ? 9.3 : 8.4;
  const matHeaderFont = getAdaptiveMaterialsFontSize(matTotales, true, scale);

  // Agrupar fases
  const warmup = sesion.fases.filter((f) => /calentamiento|activaci[oó]n|inicial/i.test(f.fase));
  const main = sesion.fases.filter(
    (f) =>
      /principal|pr[aá]ctica|reto|estaci[oó]n|desaf[ií]o/i.test(f.fase) ||
      (!warmup.includes(f) && !/vuelta|calma|final|higiene|reflexi[oó]n/i.test(f.fase))
  );
  const cool = sesion.fases.filter((f) => /vuelta|calma|final|higiene|reflexi[oó]n/i.test(f.fase));

  // Recolectar canciones para el anexo independiente
  const songsInSession: { juegoNombre: string; cancion: string; fase: string }[] = [];
  sesion.fases.forEach((f) => {
    const parts = extractCompactGameParts(f);
    if (parts.cancion && parts.cancion.trim().length > 5) {
      songsInSession.push({
        juegoNombre: parts.nombre,
        cancion: parts.cancion.trim(),
        fase: f.fase || 'Actividad',
      });
    }
  });

  // Tarjeta individual de juego blindada contra desbordes y cortes
  const renderGameCard = (
    act: ActividadEnSesion,
    tagColor: string,
    tagLabel: string,
    borderLeftColor: string,
    isFullWidth: boolean
  ) => {
    const parts = extractCompactGameParts(act);
    const padV = (isFullWidth ? 5.0 : 5.5) * scale;
    const padH = 8;
    const titleFont = getAdaptiveTitleFontSize(parts.nombre, isFullWidth, scale);
    const matText = parts.materiales.join(', ');
    const matFont = getAdaptiveMaterialsFontSize(matText, isFullWidth, scale);
    const bodyFont = Math.max(6.9, (isFullWidth ? 8.5 : 8.2) * scale);
    const metaFont = Math.max(6.7, (isFullWidth ? 8.1 : 7.8) * scale);
    const ruleFont = Math.max(6.5, (isFullWidth ? 7.8 : 7.4) * scale);

    const nivelBadge = parts.nivelDificultad
      ? renderPillCell(
          `Nivel ${parts.nivelDificultad}/5`,
          parts.nivelDificultad <= 2 ? '#dcfce7' : parts.nivelDificultad === 3 ? '#fef3c7' : '#fee2e2',
          parts.nivelDificultad <= 2 ? '#166534' : parts.nivelDificultad === 3 ? '#92400e' : '#991b1b',
          Math.max(6.5, 7.1 * scale),
          parts.nivelDificultad <= 2 ? '#86efac' : parts.nivelDificultad === 3 ? '#fcd34d' : '#fca5a5',
          'right'
        )
      : '';

    return `
      <div style="background: #ffffff; border: 1.2px solid #cbd5e1; border-left: 4.5px solid ${borderLeftColor}; border-radius: 5px; padding: ${padV.toFixed(1)}px ${padH}px; margin: 0; box-sizing: border-box; width: 100%;">
        <!-- FILA 1: BADGE DE FASE + NIVEL -->
        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 ${(3 * scale).toFixed(1)}px 0;">
          <tr>
            <td style="vertical-align: middle; text-align: left; padding: 0;">
              ${renderPillCell(`${tagLabel} • ${parts.duracion} min`, tagColor, '#ffffff', Math.max(6.8, 7.5 * scale), undefined, 'left')}
            </td>
            ${nivelBadge ? `
              <td style="vertical-align: middle; text-align: right; padding: 0; width: 82px;">
                ${nivelBadge}
              </td>
            ` : ''}
          </tr>
        </table>

        <!-- FILA 2: TÍTULO DEL JUEGO A ANCHO COMPLETO -->
        <div style="font-size: ${titleFont}; color: #0a2240; font-weight: bold; text-transform: uppercase; line-height: 1.3; margin: 0 0 ${(3.5 * scale).toFixed(1)}px 0; padding: 0; word-break: break-word; overflow-wrap: break-word;">
          ${escapeHtml(parts.nombre)}
        </div>

        <!-- FILA 3: ESPACIO, ROLES Y MATERIALES (MULTILÍNEA ADAPTABLE) -->
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: ${(3 * scale).toFixed(1)}px 6px; margin-bottom: ${(3.5 * scale).toFixed(1)}px; font-size: ${metaFont.toFixed(2)}px; color: #0f172a; line-height: 1.4; word-break: break-word; overflow-wrap: break-word;">
          <div>
            <strong style="color: #0284c7;">Espacio:</strong> ${escapeHtml(parts.organizacion)}${parts.roles ? ` &nbsp;•&nbsp; <strong style="color: #4f46e5;">Roles:</strong> ${escapeHtml(parts.roles)}` : ''}
          </div>
          ${matText ? `
            <div style="margin-top: 2px; padding-top: 2px; border-top: 1px dotted #cbd5e1; font-size: ${matFont}; color: #334155; line-height: 1.36; word-break: break-word; overflow-wrap: break-word;">
              <strong style="color: #475569;">Material:</strong> ${escapeHtml(matText)}
            </div>
          ` : ''}
        </div>

        <!-- FILA 4: DESARROLLO -->
        <div style="font-size: ${bodyFont.toFixed(2)}px; color: #1e293b; line-height: 1.46; margin-bottom: ${(3.5 * scale).toFixed(1)}px; word-break: break-word; overflow-wrap: break-word;">
          <strong style="color: #0a2240;">Desarrollo:</strong> ${escapeHtml(parts.desarrollo)}
        </div>

        <!-- AVISO DE CANCIÓN (SI EXISTE) -->
        ${parts.cancion ? `
          <div style="font-size: ${ruleFont.toFixed(2)}px; color: #7c2d12; background: #fff7ed; padding: 2.5px 6px; border-radius: 3px; margin-bottom: 3px; font-style: italic; border-left: 3px solid #f97316; line-height: 1.38;">
            <strong>Canción / Letra:</strong> Disponible en el <strong>ANEXO DE PISTA</strong> (folio siguiente).
          </div>
        ` : ''}

        <!-- FILA 5: REGLA Y VARIANTE 50/50 -->
        ${parts.normas || parts.variante ? `
          <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; margin: 1px 0 0 0;">
            <tr>
              ${parts.normas ? `
                <td style="width: ${parts.variante ? '50%' : '100%'}; vertical-align: top; padding: 0 ${parts.variante ? '3px' : '0'} 0 0;">
                  <div style="background: #fffbeb; border: 1px solid #fde68a; border-left: 2.5px solid #f59e0b; padding: ${(2.5 * scale).toFixed(1)}px 5.5px ${(3 * scale).toFixed(1)}px 5.5px; border-radius: 3px; font-size: ${ruleFont.toFixed(2)}px; line-height: 1.38; color: #1e293b; word-break: break-word; overflow-wrap: break-word;">
                    <strong style="color: #b45309;">Regla:</strong> ${escapeHtml(parts.normas)}
                  </div>
                </td>
              ` : ''}
              ${parts.variante ? `
                <td style="width: ${parts.normas ? '50%' : '100%'}; vertical-align: top; padding: 0 0 0 ${parts.normas ? '3px' : '0'};">
                  <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-left: 2.5px solid #10b981; padding: ${(2.5 * scale).toFixed(1)}px 5.5px ${(3 * scale).toFixed(1)}px 5.5px; border-radius: 3px; font-size: ${ruleFont.toFixed(2)}px; line-height: 1.38; color: #1e293b; word-break: break-word; overflow-wrap: break-word;">
                    <strong style="color: #047857;">Variante:</strong> ${escapeHtml(parts.variante)}
                  </div>
                </td>
              ` : ''}
            </tr>
          </table>
        ` : ''}
      </div>
    `;
  };

  // Cuadrícula fija 2x2 para Parte Principal
  let mainContentHtml = '';
  if (main.length <= 1) {
    mainContentHtml = main
      .map((act, mIdx) => renderGameCard(act, '#e85d04', `Juego ${mIdx + 1}`, '#f59e0b', true))
      .join('');
  } else {
    const rows: string[] = [];
    for (let i = 0; i < main.length; i += 2) {
      const g1 = main[i];
      const g2 = main[i + 1];
      rows.push(`
        <tr>
          <td style="width: 50%; vertical-align: top; padding: 0 3px ${i + 2 < main.length ? `${(4.5 * scale).toFixed(1)}px` : '0'} 0; box-sizing: border-box;">
            ${renderGameCard(g1, '#e85d04', `Juego ${i + 1}`, '#f59e0b', false)}
          </td>
          <td style="width: 50%; vertical-align: top; padding: 0 0 ${i + 2 < main.length ? `${(4.5 * scale).toFixed(1)}px` : '0'} 3px; box-sizing: border-box;">
            ${g2 ? renderGameCard(g2, '#e85d04', `Juego ${i + 2}`, '#f59e0b', false) : ''}
          </td>
        </tr>
      `);
    }
    mainContentHtml = `
      <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0; padding: 0;">
        ${rows.join('')}
      </table>
    `;
  }

  // Cabecera de bloque de fase basada en tabla fija
  const renderSectionHeader = (title: string, subtitle: string, bgColor: string) => `
    <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; background: ${bgColor}; margin: 0; border-top-left-radius: 3.5px; border-top-right-radius: 3.5px;">
      <tr>
        <td style="padding: ${(5 * scale).toFixed(1)}px 10px ${(6 * scale).toFixed(1)}px 10px; vertical-align: middle; text-align: left; font-size: ${Math.max(8.0, 9.2 * scale).toFixed(2)}px; font-weight: bold; text-transform: uppercase; color: #ffffff; line-height: 1.25;">
          ${escapeHtml(title)}
        </td>
        <td style="padding: ${(5 * scale).toFixed(1)}px 10px ${(6 * scale).toFixed(1)}px 6px; vertical-align: middle; text-align: right; font-size: ${Math.max(7.0, 7.8 * scale).toFixed(2)}px; color: #f8fafc; line-height: 1.25; width: 190px; white-space: nowrap;">
          ${escapeHtml(subtitle)}
        </td>
      </tr>
    </table>
  `;

  const sectionGap = `${(5 * scale).toFixed(1)}px`;

  // PÁGINA 1: Sesión completa en 1 solo folio A4 (una cara)
  const page1Html = `
    <div class="session-sheet-page" style="width: ${SHEET_WIDTH_PX}px; box-sizing: border-box; background: #ffffff; color: #0f172a; font-family: Arial, Helvetica, sans-serif; padding: 2px; margin: 0;">

      <!-- CABECERA INSTITUCIONAL -->
      <div style="border: 1.5px solid #0a2240; border-radius: 5px; margin-bottom: ${sectionGap}; box-sizing: border-box; background: #ffffff;">
        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; background: #0a2240; border-top-left-radius: 3.5px; border-top-right-radius: 3.5px;">
          <tr>
            <td style="width: 142px; padding: 6px 6px 6px 9px; vertical-align: middle; text-align: left;">
              ${renderPillCell('DIARIO DE PISTA EF', '#e85d04', '#ffffff', 7.3, undefined, 'left')}
            </td>
            <td style="padding: 6px 8px 6px 2px; vertical-align: middle; text-align: left; font-size: ${headerTitleFont.toFixed(2)}px; font-weight: bold; text-transform: uppercase; color: #ffffff; line-height: 1.3; word-break: break-word;">
              SESIÓN ${numSes} DE ${totalSesiones}: ${escapeHtml(titSesRaw)}
            </td>
            <td style="width: 106px; padding: 6px 9px 6px 4px; vertical-align: middle; text-align: right;">
              ${renderPillCell('60 MINUTOS', '#1d4ed8', '#dbeafe', 7.2, '#3b82f6', 'right')}
            </td>
          </tr>
        </table>

        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; background: #f8fafc; border-top: 1px solid #cbd5e1;">
          <tr>
            <td style="width: 63%; padding: ${(4 * scale).toFixed(1)}px 9px; font-size: ${Math.max(7.3, 8.2 * scale).toFixed(2)}px; color: #0f172a; line-height: 1.35; vertical-align: middle; word-break: break-word;">
              <strong style="color: #0a2240;">SdA / Nivel:</strong> ${escapeHtml(sdaTitle)} &nbsp;•&nbsp; <strong>${escapeHtml(curso)}</strong>${sdaInfo.trimestre ? ` (${escapeHtml(sdaInfo.trimestre)})` : ''}
            </td>
            <td style="width: 37%; padding: ${(4 * scale).toFixed(1)}px 9px; font-size: ${Math.max(7.1, 8.0 * scale).toFixed(2)}px; color: #0f172a; line-height: 1.35; vertical-align: middle; text-align: right; word-break: break-word;">
              <strong style="color: #0a2240;">Espacio:</strong> Pista polideportiva / Gimnasio
            </td>
          </tr>
        </table>

        ${sesion.objetivoSesion ? `
          <div style="background: #ffffff; padding: ${(3.5 * scale).toFixed(1)}px 9px ${(4 * scale).toFixed(1)}px 9px; font-size: ${Math.max(7.2, 8.1 * scale).toFixed(2)}px; color: #334155; border-top: 1px solid #e2e8f0; line-height: 1.38; word-break: break-word;">
            <strong style="color: #0369a1;">Objetivo Motriz:</strong> <em>${escapeHtml(sesion.objetivoSesion)}</em>
          </div>
        ` : ''}

        <div style="background: #fffbeb; padding: ${(4 * scale).toFixed(1)}px 9px ${(4.5 * scale).toFixed(1)}px 9px; font-size: ${matHeaderFont}; color: #78350f; border-top: 1px solid #fde68a; border-bottom-left-radius: 3.5px; border-bottom-right-radius: 3.5px; line-height: 1.4; word-break: break-word; overflow-wrap: break-word;">
          <strong style="color: #92400e;">Materiales Requeridos:</strong> ${escapeHtml(matTotales)}
        </div>
      </div>

      <!-- FASE 1: CALENTAMIENTO -->
      <div style="border: 1.5px solid #0284c7; border-radius: 5px; margin-bottom: ${sectionGap}; box-sizing: border-box; background: #f0f9ff;">
        ${renderSectionHeader('1. FASE INICIAL / ACTIVACIÓN DINÁMICA (10 MIN)', 'Puesta en marcha e implicación motriz', '#0284c7')}
        <div style="padding: ${(4 * scale).toFixed(1)}px 5px; border-top: 1px solid #bae6fd;">
          ${warmup.length > 0
            ? warmup
                .map((act, idx) => `<div style="${idx > 0 ? 'margin-top: 4px;' : ''}">${renderGameCard(act, '#0284c7', 'Calentamiento', '#0284c7', true)}</div>`)
                .join('')
            : '<p style="font-size: 8.3px; color: #64748b; margin: 3px; font-style: italic; line-height: 1.4;">Desplazamientos dinámicos, movilidad articular y juego breve de activación perceptiva.</p>'
          }
        </div>
      </div>

      <!-- FASE 2: PARTE PRINCIPAL (2x2 FIJO) -->
      <div style="border: 1.5px solid #e85d04; border-radius: 5px; margin-bottom: ${sectionGap}; box-sizing: border-box; background: #fff7ed;">
        ${renderSectionHeader('2. PARTE PRINCIPAL / DESAFÍOS Y APLICACIÓN MOTRIZ (40 MIN)', `${main.length} Retos / Juegos nucleares`, '#e85d04')}
        <div style="padding: ${(4 * scale).toFixed(1)}px 5px; border-top: 1px solid #fed7aa;">
          ${mainContentHtml}
        </div>
      </div>

      <!-- FASE 3: VUELTA A LA CALMA -->
      <div style="border: 1.5px solid #059669; border-radius: 5px; margin-bottom: ${sectionGap}; box-sizing: border-box; background: #f0fdf4;">
        ${renderSectionHeader('3. VUELTA A LA CALMA / REFLEXIÓN E HIGIENE (10 MIN)', 'Descenso de pulsaciones y hábitos', '#059669')}
        <div style="padding: ${(4 * scale).toFixed(1)}px 5px; border-top: 1px solid #a7f3d0;">
          ${cool.length > 0
            ? cool
                .map((act, idx) => `<div style="${idx > 0 ? 'margin-top: 4px;' : ''}">${renderGameCard(act, '#059669', 'Vuelta a la Calma', '#10b981', true)}</div>`)
                .join('')
            : '<p style="font-size: 8.3px; color: #64748b; margin: 3px; font-style: italic; line-height: 1.4;">Puesta en común, respiración guiada, recogida cooperativa del material y aseo personal.</p>'
          }
        </div>
      </div>

      <!-- DIARIO DEL DOCENTE A PIE DE PISTA -->
      <div style="border: 1.2px dashed #94a3b8; border-radius: 5px; padding: ${(4.5 * scale).toFixed(1)}px 9px ${(5 * scale).toFixed(1)}px 9px; background: #fafaf9; box-sizing: border-box;">
        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; border-bottom: 1px solid #e7e5e4; margin-bottom: 3px;">
          <tr>
            <td style="font-size: ${Math.max(6.9, 7.7 * scale).toFixed(2)}px; font-weight: bold; color: #0a2240; text-transform: uppercase; padding-bottom: 3px; vertical-align: middle;">
              DIARIO DE CLASE Y REGISTRO A PIE DE PISTA
            </td>
            <td style="font-size: ${Math.max(6.7, 7.4 * scale).toFixed(2)}px; font-weight: bold; color: #44403c; text-align: right; padding-bottom: 3px; vertical-align: middle; width: 255px;">
              Exentos/lesionados: __________________________
            </td>
          </tr>
        </table>

        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse;">
          <tr>
            <td style="width: 62%; vertical-align: top; padding-right: 10px;">
              <div style="color: #44403c; font-weight: bold; font-size: ${Math.max(6.8, 7.5 * scale).toFixed(2)}px; line-height: 1.28;">
                Observaciones, incidencias y adaptaciones DUA sobre la marcha:
              </div>
              <div style="height: ${(13 * scale).toFixed(0)}px; border-bottom: 1px dotted #94a3b8;"></div>
              <div style="height: ${(13 * scale).toFixed(0)}px; border-bottom: 1px dotted #94a3b8;"></div>
            </td>
            <td style="width: 38%; vertical-align: top; border-left: 1px solid #e7e5e4; padding-left: 10px; font-size: ${Math.max(6.7, 7.4 * scale).toFixed(2)}px; color: #292524; line-height: 1.48;">
              <div style="color: #44403c; font-weight: bold; margin-bottom: 2px;">Evaluación rápida de sesión:</div>
              <div>☐ Objetivo motriz alcanzado</div>
              <div>☐ Clima cooperativo y fair play</div>
              <div>☐ Ajustar tiempo/reglas próxima sesión</div>
            </td>
          </tr>
        </table>
      </div>

      <!-- PIE DE HOJA -->
      <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 3px; border-top: 1px solid #e2e8f0;">
        <tr>
          <td style="padding-top: 2.5px; font-size: 6.9px; color: #64748b; text-align: left;">
            Crea-EF • Planificación Curricular y Diario de Pista LOMLOE
          </td>
          <td style="padding-top: 2.5px; font-size: 6.9px; color: #64748b; text-align: right;">
            Sesión ${numSes} de ${totalSesiones} • Formato 1 Folio A4 (1 cara)${songsInSession.length > 0 ? ' + Anexo Cancionero' : ''}
          </td>
        </tr>
      </table>
    </div>
  `;

  const pages: string[] = [page1Html];

  // PÁGINA 2 (OPCIONAL): Anexo independiente con letras completas de canciones
  if (songsInSession.length > 0) {
    pages.push(`
      <div class="session-sheet-page" style="width: ${SHEET_WIDTH_PX}px; box-sizing: border-box; background: #ffffff; color: #0f172a; font-family: Arial, Helvetica, sans-serif; padding: 2px; margin: 0;">
        <div style="border: 1.5px solid #7c2d12; border-radius: 5px; margin-bottom: 8px; box-sizing: border-box;">
          <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; background: #7c2d12; border-top-left-radius: 3.5px; border-top-right-radius: 3.5px;">
            <tr>
              <td style="padding: 7px 10px; vertical-align: middle; font-size: 10.5px; font-weight: bold; text-transform: uppercase; color: #ffffff;">
                ANEXO DE PISTA: CANCIONERO Y RETAHÍLAS MOTORAS
              </td>
              <td style="padding: 7px 10px; vertical-align: middle; text-align: right; width: 165px;">
                ${renderPillCell(`SESIÓN ${numSes} • ANEXO`, '#ea580c', '#ffffff', 7.3, undefined, 'right')}
              </td>
            </tr>
          </table>
          <div style="background: #fff7ed; padding: 5.5px 10px; font-size: 8.4px; color: #9a3412; line-height: 1.42; border-top: 1px solid #fed7aa; border-bottom-left-radius: 3.5px; border-bottom-right-radius: 3.5px;">
            Letras completas y pautas de entonación de los juegos de la <strong>Sesión ${numSes} (${escapeHtml(titSesRaw)})</strong>. Complementa el folio principal de 1 carilla.
          </div>
        </div>

        ${songsInSession
          .map(
            (s, idx) => `
          <div style="background: #ffffff; border: 1.5px solid #fed7aa; border-left: 6px solid #f97316; border-radius: 5px; padding: 9px 12px; margin-bottom: 8px; box-sizing: border-box;">
            <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse; border-bottom: 1px solid #fed7aa; margin-bottom: 6px;">
              <tr>
                <td style="padding-bottom: 5px; font-size: 10.5px; font-weight: bold; color: #9a3412; text-transform: uppercase;">
                  Canción ${idx + 1}: ${escapeHtml(s.juegoNombre)}
                </td>
                <td style="padding-bottom: 5px; text-align: right; width: 160px;">
                  ${renderPillCell(`Fase: ${s.fase}`, '#ffedd5', '#c2410c', 7.0, '#fdba74', 'right')}
                </td>
              </tr>
            </table>
            <div style="font-size: 9.8px; color: #431407; line-height: 1.6; font-style: italic; background: #fffaf0; padding: 9px 12px; border-radius: 4px; border: 1px dashed #fdba74; white-space: pre-line;">
              ${escapeHtml(s.cancion)}
            </div>
          </div>
        `
          )
          .join('')}

        <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse; margin-top: 8px; border-top: 1px solid #e2e8f0;">
          <tr>
            <td style="padding-top: 3px; font-size: 7px; color: #64748b;">Crea-EF • Planificación Curricular y Diario de Pista LOMLOE</td>
            <td style="padding-top: 3px; font-size: 7px; color: #64748b; text-align: right;">Sesión ${numSes} de ${totalSesiones} • Folio Anexo Cancionero</td>
          </tr>
        </table>
      </div>
    `);
  }

  return pages;
}

/**
 * Mantiene compatibilidad si algún componente importa el HTML concatenado.
 */
export function renderSessionSheetHtml(
  sesion: SesionTrabajo,
  sdaInfo: SdaInfoForSheet,
  sesionIdx: number = 0,
  totalSesiones: number = 6,
  overrideScale?: number
): string {
  return renderSessionSheetPages(sesion, sdaInfo, sesionIdx, totalSesiones, overrideScale).join('');
}

/**
 * Selecciona la escala de mayor legibilidad posible que quepa íntegra
 * dentro de 1 folio A4 (una sola cara) para esa sesión concreta.
 */
function buildAutoFittedSessionPages(
  sesion: SesionTrabajo,
  sdaInfo: SdaInfoForSheet,
  sesionIdx: number,
  totalSesiones: number
): string[] {
  const scalesToTry = [1.0, 0.95, 0.90, 0.85, 0.80, 0.75, 0.70];
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.left = '-10000px';
  probe.style.top = '0';
  probe.style.width = `${SHEET_WIDTH_PX}px`;
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.background = '#ffffff';
  document.body.appendChild(probe);

  try {
    let lastPages: string[] = [];
    for (const s of scalesToTry) {
      const pages = renderSessionSheetPages(sesion, sdaInfo, sesionIdx, totalSesiones, s);
      lastPages = pages;
      probe.innerHTML = pages[0];
      const pageEl = probe.querySelector('.session-sheet-page') as HTMLElement | null;
      const height = pageEl ? pageEl.offsetHeight : probe.offsetHeight;
      if (height <= TARGET_PAGE_HEIGHT_PX) {
        return pages;
      }
    }
    return lastPages;
  } finally {
    document.body.removeChild(probe);
  }
}

/**
 * Renderiza UNA página HTML independiente en un canvas de alta resolución
 * y la coloca en el documento jsPDF ajustada proporcionalmente dentro de
 * exactamente 1 folio A4 (centrada horizontalmente y alineada al margen superior).
 *
 * Esto elimina al 100% los cortes en el margen derecho, los saltos desfasados
 * entre sesiones y el desbordamiento de una sesión a dos folios.
 */
async function appendHtmlPageToPdf(pdf: jsPDF, pageHtml: string, isFirstPage: boolean): Promise<void> {
  const wrapper = document.createElement('div');
  wrapper.style.position = 'fixed';
  wrapper.style.left = '-10000px';
  wrapper.style.top = '0';
  wrapper.style.width = `${SHEET_WIDTH_PX + 8}px`;
  wrapper.style.padding = '4px';
  wrapper.style.margin = '0';
  wrapper.style.boxSizing = 'border-box';
  wrapper.style.background = '#ffffff';
  wrapper.style.zIndex = '-1';
  wrapper.innerHTML = `
    <style>
      .pdf-single-page-root, .pdf-single-page-root * {
        box-sizing: border-box !important;
        font-family: Arial, Helvetica, sans-serif !important;
      }
    </style>
    <div class="pdf-single-page-root" style="width: ${SHEET_WIDTH_PX}px; background: #ffffff; margin: 0; padding: 0;">
      ${pageHtml}
    </div>
  `;

  document.body.appendChild(wrapper);

  try {
    // Esperar un frame para asegurar cálculo exacto de alturas/fuentes
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const captureTarget = (wrapper.querySelector('.pdf-single-page-root') as HTMLElement) || wrapper;
    const captureWidth = Math.max(SHEET_WIDTH_PX, Math.ceil(captureTarget.scrollWidth));
    const captureHeight = Math.ceil(captureTarget.scrollHeight);

    const canvas: HTMLCanvasElement = await html2canvas(captureTarget, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      scrollX: 0,
      scrollY: 0,
      width: captureWidth,
      height: captureHeight,
      windowWidth: Math.max(1200, captureWidth + 100),
      windowHeight: Math.max(1200, captureHeight + 100),
    });

    if (!isFirstPage) {
      pdf.addPage('a4', 'portrait');
    }

    const imgData = canvas.toDataURL('image/jpeg', 0.96);
    // Ajuste proporcional estricto: SIEMPRE cabe entero en ancho y en alto en 1 A4
    const ratio = Math.min(PRINTABLE_W_MM / canvas.width, PRINTABLE_H_MM / canvas.height);
    const drawW = canvas.width * ratio;
    const drawH = canvas.height * ratio;
    const posX = (A4_WIDTH_MM - drawW) / 2;
    const posY = MARGIN_TOP_MM;

    pdf.addImage(imgData, 'JPEG', posX, posY, drawW, drawH, undefined, 'FAST');
  } finally {
    document.body.removeChild(wrapper);
  }
}

/**
 * Descarga una única sesión en PDF garantizando EXACTAMENTE 1 folio A4 (1 cara)
 * sin cortes derechos ni desbordes (+ anexo independiente solo si hay canciones).
 */
export async function downloadSingleSessionSheetPdf(
  sesion: SesionTrabajo,
  sdaInfo: SdaInfoForSheet,
  sesionIdx: number = 0,
  totalSesiones: number = 6
): Promise<void> {
  const numSes = sesion.numeroSesion || sesionIdx + 1;
  const cleanTitle = (sesion.titulo || `Sesion_${numSes}`).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 25);

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const pages = buildAutoFittedSessionPages(sesion, sdaInfo, sesionIdx, totalSesiones);

  for (let i = 0; i < pages.length; i++) {
    await appendHtmlPageToPdf(pdf, pages[i], i === 0);
  }

  pdf.save(`Ficha_Pista_Sesion_${numSes}_${cleanTitle}.pdf`);
}

/**
 * Descarga el cuaderno completo de pista con todas las sesiones:
 * cada sesión se renderiza de forma independiente y ocupa EXACTAMENTE 1 folio A4
 * perfectamente centrado, empezando siempre en el margen superior exacto.
 */
export async function downloadAllSessionsNotebookPdf(
  sesiones: SesionTrabajo[],
  sdaInfo: SdaInfoForSheet
): Promise<void> {
  if (!sesiones || sesiones.length === 0) return;

  const cleanSdaTitle = (sdaInfo.titulo || sdaInfo.tematica || 'SdA_EF').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

  let isFirst = true;
  for (let idx = 0; idx < sesiones.length; idx++) {
    const pages = buildAutoFittedSessionPages(sesiones[idx], sdaInfo, idx, sesiones.length);
    for (const pageHtml of pages) {
      await appendHtmlPageToPdf(pdf, pageHtml, isFirst);
      isFirst = false;
    }
  }

  pdf.save(`Cuaderno_Pista_Todas_Sesiones_${cleanSdaTitle}.pdf`);
}
