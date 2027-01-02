import React, { useState, useEffect, useRef } from 'react';
// @ts-ignore
import html2pdf from 'html2pdf.js';
import {
  Calendar,
  Clock,
  RefreshCw,
  Folder,
  FileText,
  Sparkles,
  ArrowLeft,
  ArrowRight,
  Database,
  CheckCircle2,
  FolderOpen,
  Cloud,
  FileSearch,
  AlertCircle,
  Plus,
  Trash2,
  FileCheck,
  FileSpreadsheet,
  Upload,
  Printer,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  Ciclo,
  Curso,
  EtapaEducativa,
  ComunidadAutonoma,
  ModeloEstructuraSesion,
  SesionTrabajo,
  ActividadEnSesion,
  formatGameDescription,
  renderFormattedGameDescriptionHtml,
} from '../types';
import { GoogleDriveSelectorModal } from './GoogleDriveSelectorModal';
import { ExcelGameDatabaseModal } from './ExcelGameDatabaseModal';
import { LocalFilesModal } from './LocalFilesModal';
import { GenerationProgressModal, GenerationType } from './GenerationProgressModal';
import { renderOfficialDocumentHeaderHtml } from '../utils/documentHeader';
import { getTacticalPitchHtml, detectPitchType } from '../utils/tacticalPitch';
import { downloadDuaCardsPdf, downloadAcrosportCardsPdf } from '../utils/cardDecksPdf';
import { downloadSingleSessionSheetPdf, downloadAllSessionsNotebookPdf } from '../utils/sessionSheetPdf';
import { pickAlternativeGameFromBanco, formatBancoGameToDescription, BANCO_JUEGOS_PROPIO } from '../utils/bancoJuegosMatcher';

interface Step5Props {
  numSesiones: number;
  curso: Curso;
  ciclo: Ciclo;
  tematica: string;
  modeloEstructura: ModeloEstructuraSesion;
  criteriosSeleccionados: string[];
  saberesSeleccionados?: string[];
  etapa?: EtapaEducativa;
  comunidad?: ComunidadAutonoma;
  sesiones: SesionTrabajo[];
  setSesiones: (v: SesionTrabajo[]) => void;
  driveFolderId?: string;
  setDriveFolderId?: (v: string) => void;
  driveDocumentationText?: string;
  setDriveDocumentationText?: (v: string) => void;
  porcentajeDrive?: number;
  setPorcentajeDrive?: (v: number) => void;
  porcentajeBancoJuegos?: number;
  setPorcentajeBancoJuegos?: (v: number) => void;
  porcentajeIA?: number;
  setPorcentajeIA?: (v: number) => void;
  onPrev: () => void;
  onNext: () => void;
}

export const Step5Sessions: React.FC<Step5Props> = ({
  numSesiones,
  curso,
  ciclo,
  tematica,
  modeloEstructura,
  criteriosSeleccionados,
  saberesSeleccionados = [],
  etapa = 'Primaria',
  comunidad = 'Andalucía',
  sesiones,
  setSesiones,
  driveFolderId = '',
  setDriveFolderId,
  driveDocumentationText = '',
  setDriveDocumentationText,
  porcentajeDrive: initialPDrive = 0,
  setPorcentajeDrive: setParentPDrive,
  porcentajeBancoJuegos: initialPBanco = 0,
  setPorcentajeBancoJuegos: setParentPBanco,
  porcentajeIA: initialPIA = 100,
  setPorcentajeIA: setParentPIA,
  onPrev,
  onNext,
}) => {
  const [activeSessionIndex, setActiveSessionIndex] = useState<number>(0);
  const [loadingAi, setLoadingAi] = useState<boolean>(false);
  const [isDriveModalOpen, setIsDriveModalOpen] = useState<boolean>(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState<boolean>(false);
  const [isLocalFilesModalOpen, setIsLocalFilesModalOpen] = useState<boolean>(false);
  const [selectedFolderName, setSelectedFolderName] = useState<string>('');
  const [docText, setDocText] = useState<string>(driveDocumentationText);
  const [sourceFiles, setSourceFiles] = useState<string[]>([]);
  const [fuentesUtilizadas, setFuentesUtilizadas] = useState<string[]>([]);
  const [porcentajeDrive, setPorcentajeDriveState] = useState<number>(initialPDrive);
  const [porcentajeBancoJuegos, setPorcentajeBancoJuegosState] = useState<number>(initialPBanco);
  const [porcentajeIA, setPorcentajeIAState] = useState<number>(initialPIA);
  const [includeTacticalPitchInWord, setIncludeTacticalPitchInWord] = useState<boolean>(false);
  const [showTacticalPitchInCards, setShowTacticalPitchInCards] = useState<boolean>(true);
  const [juegosEliminados, setJuegosEliminados] = useState<string[]>([]);
  const [errorDrive, setErrorDrive] = useState<string | null>(null);
  const [successDrive, setSuccessDrive] = useState<string | null>(null);

  const updatePDrive = (val: number) => {
    setPorcentajeDriveState(val);
    if (setParentPDrive) setParentPDrive(val);
  };
  const updatePBanco = (val: number) => {
    setPorcentajeBancoJuegosState(val);
    if (setParentPBanco) setParentPBanco(val);
  };
  const updatePIA = (val: number) => {
    setPorcentajeIAState(val);
    if (setParentPIA) setParentPIA(val);
  };

  useEffect(() => {
    if (driveDocumentationText !== undefined && driveDocumentationText !== docText) {
      setDocText(driveDocumentationText);
    }
  }, [driveDocumentationText]);

  useEffect(() => {
    if (typeof initialPDrive === 'number') setPorcentajeDriveState(initialPDrive);
    if (typeof initialPBanco === 'number') setPorcentajeBancoJuegosState(initialPBanco);
    if (typeof initialPIA === 'number') setPorcentajeIAState(initialPIA);
  }, [initialPDrive, initialPBanco, initialPIA]);

  const handleAddLocalDocumentation = (extractedText: string, fileName: string) => {
    const formattedEntry = `\n\n--- ARCHIVO LOCAL: ${fileName} ---\n${extractedText}`;
    const newDocText = docText ? `${docText}${formattedEntry}` : `--- ARCHIVO LOCAL: ${fileName} ---\n${extractedText}`;
    setDocText(newDocText);
    if (setDriveDocumentationText) setDriveDocumentationText(newDocText);

    if (!sourceFiles.includes(fileName)) {
      setSourceFiles((prev) => [...prev, fileName]);
    }

    setSuccessDrive(`Archivo local "${fileName}" procesado e incorporado correctamente a la base de conocimiento.`);
    updatePDrive(Math.min(100, (porcentajeDrive || 0) + 25));
    updatePIA(Math.max(0, (porcentajeIA || 100) - 25));
  };

  const [enrichingSession, setEnrichingSession] = useState<boolean>(false);
  const [isProgressModalOpen, setIsProgressModalOpen] = useState(false);
  const [progressModalFinished, setProgressModalFinished] = useState(false);
  const [progressModalError, setProgressModalError] = useState<string | null>(null);
  const [progressModalType, setProgressModalType] = useState<GenerationType>('sessions');
  const [progressModalTitle, setProgressModalTitle] = useState<string | undefined>(undefined);
  const [progressModalSubtitle, setProgressModalSubtitle] = useState<string | undefined>(undefined);
  const sessionsTrackRef = useRef<HTMLDivElement>(null);

  const scrollSessionsTrack = (direction: 'left' | 'right') => {
    if (sessionsTrackRef.current) {
      const scrollAmount = 260;
      sessionsTrackRef.current.scrollBy({
        left: direction === 'left' ? -scrollAmount : scrollAmount,
        behavior: 'smooth',
      });
    }
  };

  const handleEnrichFullSession = async () => {
    const copy = [...sesiones];
    const targetSession = copy[activeSessionIndex];
    if (!targetSession) return;

    setProgressModalType('sessions');
    setProgressModalTitle(`Completando y enriqueciendo Sesión ${activeSessionIndex + 1}`);
    setProgressModalSubtitle('Generando nuevos juegos alineados con los saberes y contenidos...');
    setProgressModalError(null);
    setProgressModalFinished(false);
    setIsProgressModalOpen(true);
    setEnrichingSession(true);
    setErrorDrive(null);
    try {
      // Juegos presentes en todas las demás sesiones para no repetir ninguno
      const juegosExistentes = sesiones
        .flatMap((s, idx) => (idx !== activeSessionIndex ? (s.fases || []).map((f) => f.nombreJuego) : []))
        .filter(Boolean);

      const res = await fetch('/api/ai/enrich-full-session', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'x-user-api-key': (localStorage.getItem('current_user_email') ? localStorage.getItem('user_gemini_api_key_' + localStorage.getItem('current_user_email')) : localStorage.getItem('user_gemini_api_key')) || ''
        },
        body: JSON.stringify({
          sesion: targetSession,
          numeroSesion: activeSessionIndex + 1,
          totalSesiones: numSesiones,
          tematica,
          curso,
          ciclo,
          etapa,
          comunidad,
          modeloEstructura,
          criteriosSeleccionados,
          saberesSeleccionados,
          juegosEliminados,
          juegosExistentes,
          driveDocumentationText: docText ? docText.slice(0, 30000) : '',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al completar y enriquecer la sesión.');
      if (data.sesionActualizada && Array.isArray(data.sesionActualizada.fases)) {
        copy[activeSessionIndex].fases = data.sesionActualizada.fases;
        if (data.sesionActualizada.titulo) {
          copy[activeSessionIndex].titulo = data.sesionActualizada.titulo;
        }
        if (data.sesionActualizada.objetivoSesion) {
          copy[activeSessionIndex].objetivoSesion = data.sesionActualizada.objetivoSesion;
        }
        if (Array.isArray(data.sesionActualizada.materialesTotales)) {
          copy[activeSessionIndex].materialesTotales = data.sesionActualizada.materialesTotales;
        }
        setSesiones(copy);
        setSuccessDrive(`✓ Sesión ${activeSessionIndex + 1} completada con nuevos juegos alineados a los contenidos.`);

        setProgressModalFinished(true);
        setTimeout(() => {
          setIsProgressModalOpen(false);
          setProgressModalFinished(false);
        }, 700);
      }
    } catch (err: any) {
      console.error(err);
      setErrorDrive(err.message || 'No se pudo completar la sesión.');
      setProgressModalError(err.message || 'No se pudo completar la sesión.');
    } finally {
      setEnrichingSession(false);
    }
  };

  const handleClearAllSourcesAndBank = () => {
    setDocText('');
    if (setDriveDocumentationText) setDriveDocumentationText('');
    setSelectedFolderName('');
    if (setDriveFolderId) setDriveFolderId('');
    setSourceFiles([]);
    setFuentesUtilizadas([]);
    updatePDrive(0);
    updatePBanco(0);
    updatePIA(100);
    try {
      localStorage.removeItem('custom_excel_games_database');
      localStorage.removeItem('sda_drive_access_token');
      localStorage.removeItem('google_access_token');
      localStorage.removeItem('sda_drive_folder_id');
      localStorage.removeItem('sda_drive_folder_name');
      localStorage.removeItem('sda_drive_doc_text');
      sessionStorage.removeItem('google_access_token');
      sessionStorage.clear();
    } catch (e) {
      console.warn('Error clearing tokens from storage', e);
    }
    setSuccessDrive('✓ Se han vaciado todas las fuentes importadas (Excel, Drive y archivos) y desconectado las cuentas de Google. Las sesiones se generarán 100% con IA Gemini.');
    setErrorDrive(null);
  };

  // Manual Activity Modal / Box State
  const [showManualActivityModal, setShowManualActivityModal] = useState<boolean>(false);
  const [manualPart, setManualPart] = useState<string>('Parte Principal / Práctica');
  const [manualTitle, setManualTitle] = useState<string>('');
  const [manualDev, setManualDev] = useState<string>('');
  const [manualMaterials, setManualMaterials] = useState<string>('');
  const [manualDuration, setManualDuration] = useState<number>(15);
  const [downloadingRubric, setDownloadingRubric] = useState<boolean>(false);
  const [downloadingSheet, setDownloadingSheet] = useState<boolean>(false);
  const [downloadingNotebook, setDownloadingNotebook] = useState<boolean>(false);

  const handleDownloadSheet = async (sessionIdx: number) => {
    const session = sesiones[sessionIdx];
    if (!session) return;
    setDownloadingSheet(true);
    try {
      await downloadSingleSessionSheetPdf(session, {
        titulo: tematica,
        tematica,
        curso,
        ciclo,
        numSesiones,
      }, sessionIdx, sesiones.length);
    } catch (e) {
      console.error('Error descargando Ficha de Pista:', e);
    } finally {
      setDownloadingSheet(false);
    }
  };

  const handleDownloadNotebook = async () => {
    if (!sesiones || sesiones.length === 0) return;
    setDownloadingNotebook(true);
    try {
      await downloadAllSessionsNotebookPdf(sesiones, {
        titulo: tematica,
        tematica,
        curso,
        ciclo,
        numSesiones,
      });
    } catch (e) {
      console.error('Error descargando Cuaderno de Pista:', e);
    } finally {
      setDownloadingNotebook(false);
    }
  };

  const handleDownloadSessionRubric = async (sessionIdx: number) => {
    const session = sesiones[sessionIdx];
    if (!session) return;

    setDownloadingRubric(true);
    try {
      const res = await fetch('/api/ai/generate-session-rubric', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'x-user-api-key': (localStorage.getItem('current_user_email') ? localStorage.getItem('user_gemini_api_key_' + localStorage.getItem('current_user_email')) : localStorage.getItem('user_gemini_api_key')) || ''
        },
        body: JSON.stringify({
          sesiones: [session],
          tematica,
          curso,
          criteriosSeleccionados,
        }),
      });

      const data = await res.json();
      const rubricaItems = data.rubrica && Array.isArray(data.rubrica) ? data.rubrica : [];

      const container = document.createElement('div');
      container.style.padding = '20px';
      container.style.fontFamily = 'Arial, sans-serif';
      container.style.color = '#0f172a';

      const gamesList = (session.fases || [])
        .map((f) => `<li><strong>${f.nombreJuego}</strong> (${f.fase} - ${f.duracionMin} min)</li>`)
        .join('');

      let rubricTableHtml = '';
      if (rubricaItems.length > 0) {
        rubricTableHtml = rubricaItems
          .map(
            (r: any) => `
          <div style="margin-bottom: 20px; page-break-inside: avoid;">
            <div style="background-color: #312e81; color: white; padding: 8px 12px; font-weight: bold; font-size: 11pt; border-radius: 4px 4px 0 0;">
              ${r.criterioCodigo}
            </div>
            <div style="background-color: #f1f5f9; padding: 8px 12px; font-size: 10pt; border-left: 1px solid #cbd5e1; border-right: 1px solid #cbd5e1; color: #334155;">
              ${r.criterioTexto}
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-top: 0;">
              <thead>
                <tr style="background-color: #e0e7ff; color: #1e1b4b;">
                  <th style="padding: 6px; border: 1px solid #cbd5e1; width: 25%;">Iniciado (1-4)</th>
                  <th style="padding: 6px; border: 1px solid #cbd5e1; width: 25%;">En proceso (5-6)</th>
                  <th style="padding: 6px; border: 1px solid #cbd5e1; width: 25%;">Conseguido (7-8)</th>
                  <th style="padding: 6px; border: 1px solid #cbd5e1; width: 25%;">Excelente (9-10)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  ${(r.niveles || [])
                    .map(
                      (n: any) => `
                    <td style="padding: 8px; border: 1px solid #cbd5e1; vertical-align: top;">
                      <strong style="color: #4338ca; display: block; margin-bottom: 4px;">${n.nivel}</strong>
                      ${n.descriptor}
                    </td>
                  `
                    )
                    .join('')}
                </tr>
              </tbody>
            </table>
          </div>
        `
          )
          .join('');
      } else {
        rubricTableHtml = `
          <div style="padding: 12px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 10pt;">
            Rúbrica Cualitativa de Evaluación para la Sesión ${sessionIdx + 1}: ${session.titulo}. Vincula la práctica motriz con los Criterios LOMLOE seleccionados.
          </div>
        `;
      }

      container.innerHTML = `
        ${renderOfficialDocumentHeaderHtml(`RÚBRICA DE EVALUACIÓN FORMADORA - SESIÓN ${sessionIdx + 1}`, `RUBRICA-SESION-${sessionIdx + 1}-2026`)}
        <div style="background: #1e1b4b; color: white; padding: 16px; border-radius: 8px; margin-bottom: 16px; text-align: center;">
          <h1 style="margin: 0; font-size: 18pt; font-weight: 900; color: white;">RÚBRICA DE EVALUACIÓN FORMADORA (4 NIVELES)</h1>
          <p style="margin: 4px 0 0 0; font-size: 11pt; color: #fbbf24; font-weight: bold;">
            SESIÓN ${sessionIdx + 1}: ${(session.titulo || 'EDUCACIÓN FÍSICA').toUpperCase()}
          </p>
        </div>

        <div style="border: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 14px; border-radius: 6px; margin-bottom: 16px; font-size: 10pt; line-height: 1.5;">
          <div><strong>Curso:</strong> ${curso} (${ciclo}) | <strong>Temática SdA:</strong> ${tematica}</div>
          <div><strong>Criterios de Evaluación LOMLOE Asociados:</strong> ${criteriosSeleccionados.join(', ') || 'General EF'}</div>
          <div style="margin-top: 6px;"><strong>Juegos y Actividades de la Sesión:</strong></div>
          <ul style="margin: 4px 0 0 16px; padding: 0;">${gamesList}</ul>
        </div>

        ${rubricTableHtml}
      `;

      const opt = {
        margin: 8,
        filename: `Rubrica_Sesion_${sessionIdx + 1}_${(session.titulo || 'EF').replace(/[^a-zA-Z0-9]/g, '_')}.pdf`,
        image: { type: 'jpeg' as const, quality: 0.98 },
        html2canvas: { scale: 2 },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' as const },
      };

      html2pdf().set(opt).from(container).save();
    } catch (e) {
      console.error('Error downloading session rubric:', e);
      alert('Ocurrió un error al generar la rúbrica de esta sesión. Por favor reinténtalo.');
    } finally {
      setDownloadingRubric(false);
    }
  };

  const handleDriveImport = (data: {
    folderId: string;
    folderName: string;
    documentationText: string;
    fileCount: number;
    sourceFiles?: string[];
  }) => {
    if (setDriveFolderId) setDriveFolderId(data.folderId);
    setSelectedFolderName(data.folderName);
    setDocText(data.documentationText);
    if (setDriveDocumentationText) setDriveDocumentationText(data.documentationText);

    if (data.sourceFiles && data.sourceFiles.length > 0) {
      setSourceFiles(data.sourceFiles);
    } else if (data.folderName) {
      setSourceFiles([data.folderName]);
    }

    setSuccessDrive(
      `✓ Recursos de Drive importados con éxito (${data.fileCount} archivos leídos). La IA buscará en tus carpetas juegos acordes a la temática y ciclo.`
    );
    setErrorDrive(null);
  };

  const handleSaveManualActivity = () => {
    if (!manualTitle.trim()) return;

    const copy = [...sesiones];
    if (!copy[activeSessionIndex]) return;

    copy[activeSessionIndex].fases.push({
      fase: manualPart,
      duracionMin: manualDuration || 15,
      nombreJuego: manualTitle,
      descripcion: manualDev,
      materiales: manualMaterials
        ? manualMaterials.split(',').map((s) => s.trim())
        : [],
    });

    setSesiones(copy);
    setShowManualActivityModal(false);
    setManualTitle('');
    setManualDev('');
    setManualMaterials('');
  };

  // Generate sessions with AI (reading Drive documentation if available)
  const handleGenerateSessionsAI = async () => {
    setProgressModalType('sessions');
    setProgressModalTitle(undefined);
    setProgressModalSubtitle(undefined);
    setProgressModalError(null);
    setProgressModalFinished(false);
    setIsProgressModalOpen(true);
    setLoadingAi(true);
    setErrorDrive(null);
    try {
      const res = await fetch('/api/ai/generate-sessions', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'x-user-api-key': (localStorage.getItem('current_user_email') ? localStorage.getItem('user_gemini_api_key_' + localStorage.getItem('current_user_email')) : localStorage.getItem('user_gemini_api_key')) || ''
        },
        body: JSON.stringify({
          numSesiones,
          curso,
          ciclo,
          etapa,
          comunidad,
          tematica,
          modeloEstructura,
          criteriosSeleccionados,
          saberesSeleccionados,
          driveDocumentationText: docText ? docText.slice(0, 45000) : '',
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al generar las sesiones con IA.');

      if (data.sesiones && Array.isArray(data.sesiones)) {
        const formattedSesiones = data.sesiones.map((ses: SesionTrabajo) => ({
          ...ses,
          fases: ses.fases ? ses.fases.map((f: ActividadEnSesion) => ({
            ...f,
            descripcion: formatGameDescription(f.descripcion),
          })) : [],
        }));
        setSesiones(formattedSesiones);
        if (typeof data.porcentajeDrive === 'number') updatePDrive(data.porcentajeDrive);
        if (typeof data.porcentajeBancoJuegos === 'number') updatePBanco(data.porcentajeBancoJuegos);
        if (typeof data.porcentajeIA === 'number') updatePIA(data.porcentajeIA);
        if (Array.isArray(data.fuentesUtilizadas)) {
          setFuentesUtilizadas(data.fuentesUtilizadas);
        }
        setActiveSessionIndex(0);

        setProgressModalFinished(true);
        setTimeout(() => {
          setIsProgressModalOpen(false);
          setProgressModalFinished(false);
        }, 700);
      }
    } catch (e: any) {
      console.error(e);
      setErrorDrive(e.message || 'Error al generar las sesiones.');
      setProgressModalError(e.message || 'Error al generar las sesiones.');
    } finally {
      setLoadingAi(false);
    }
  };

  const handleUpdateFase = (
    sesIndex: number,
    faseIndex: number,
    field: 'nombreJuego' | 'descripcion' | 'duracionMin' | 'esquemaGrafico',
    val: any
  ) => {
    const copy = [...sesiones];
    const target = copy[sesIndex].fases[faseIndex];
    if (field === 'duracionMin') {
      target.duracionMin = parseInt(val) || 10;
    } else {
      target[field] = val;
    }
    setSesiones(copy);
  };

  const handleAddFase = (sesIndex: number) => {
    const copy = [...sesiones];
    copy[sesIndex].fases.push({
      fase: 'Nueva Fase',
      duracionMin: 10,
      nombreJuego: 'Nueva Actividad',
      descripcion: 'Escribe aquí la descripción de la actividad...',
      materiales: [],
    });
    setSesiones(copy);
  };

  const handleDeleteFase = (sesIndex: number, faseIndex: number) => {
    const copy = [...sesiones];
    const targetFase = copy[sesIndex]?.fases?.[faseIndex];
    if (targetFase && targetFase.nombreJuego) {
      const gName = targetFase.nombreJuego.trim();
      if (gName) {
        setJuegosEliminados((prev) => Array.from(new Set([...prev, gName])));
      }
    }
    copy[sesIndex].fases.splice(faseIndex, 1);
    setSesiones(copy);
  };

  const handleSwapGameFromBanco = (sesIndex: number, faseIndex: number) => {
    const copy = [...sesiones];
    const targetFase = copy[sesIndex]?.fases?.[faseIndex];
    if (!targetFase) return;

    const currentName = (targetFase.nombreJuego || '').trim();
    const allUsedNames = sesiones.flatMap((s) =>
      (s.fases || []).map((f) => (f.nombreJuego || '').trim()).filter(Boolean)
    );
    const excludeNames = Array.from(new Set([...allUsedNames, ...juegosEliminados]));

    const replacement = pickAlternativeGameFromBanco({
      faseLabel: targetFase.fase,
      ciclo,
      etapa,
      curso,
      tematica,
      saberesSeleccionados,
      excludeNames,
      targetDifficulty: targetFase.nivelDificultad,
    });

    if (!replacement) {
      alert('No se encontraron más juegos disponibles en el Banco Propio Crea-Ef para esta fase sin repetir.');
      return;
    }

    if (currentName) {
      setJuegosEliminados((prev) => Array.from(new Set([...prev, currentName])));
    }

    copy[sesIndex].fases[faseIndex] = {
      ...targetFase,
      nombreJuego: replacement.nombre,
      descripcion: formatGameDescription(formatBancoGameToDescription(replacement)),
      materiales: replacement.materiales.length > 0 ? replacement.materiales : ['Sin material'],
      nivelDificultad: replacement.nivelDificultad,
      adaptacionDUA: replacement.dua || targetFase.adaptacionDUA,
      evolucionPedagogica: `Sustituido desde Banco Propio Crea-Ef (Bloque ${replacement.bloqueLOMLOE}, Nivel ${replacement.nivelDificultad}/5).`,
      ...( { origen: 'banco' } as any ),
    };
    setSesiones(copy);
  };

  const handleDownloadSessionsWord = () => {
    if (!sesiones || sesiones.length === 0) return;

    const sessionsHtml = sesiones.map((ses, sIdx) => {
      const sesNum = ses.numeroSesion || sIdx + 1;
      const cleanTitle = (ses.titulo || `Sesión ${sesNum}`).replace(/^Sesión\s*\d+:\s*/i, '');

      const fasesHtml = (ses.fases || []).map((f) => `
        <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px; margin-bottom: 10px; border-radius: 6px;">
          <div style="background-color: #f8fafc; border-left: 5px solid #f59e0b; padding: 6px 10px; margin-bottom: 8px; border-radius: 4px; display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 13.5pt; font-weight: 900; color: #1e1b4b; text-transform: uppercase;">
              ${f.nombreJuego || 'Actividad'}
            </span>
            <span style="background-color: #fef3c7; color: #92400e; font-size: 9.5pt; font-weight: bold; padding: 2px 8px; border-radius: 4px;">
              ${f.fase} (${f.duracionMin} min)
            </span>
          </div>
          <div style="font-size: 10pt; color: #334155; line-height: 1.5; text-align: justify;">
            ${renderFormattedGameDescriptionHtml(f.descripcion)}
          </div>
          ${includeTacticalPitchInWord ? getTacticalPitchHtml(detectPitchType(f.descripcion, f.nombreJuego), f.nombreJuego, f.esquemaTactico, f.descripcion) : ''}
          ${f.esquemaGrafico ? `<p style="margin-top: 6px; font-size: 9.5pt; color: #92400e; background: #fef3c7; padding: 6px 10px; border-radius: 4px; font-style: italic;">🎨 <strong>Organización Espacial:</strong> ${f.esquemaGrafico}</p>` : ''}
        </div>
      `).join('');

      return `
        <div style="margin-bottom: 16px; page-break-inside: auto; border: 1.5px solid #0a2240; border-radius: 6px; padding: 12px; background-color: #f8fafc;">
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 10px;">
            <tr style="background-color: #0a2240; color: #ffffff;">
              <th style="padding: 8px 12px; text-align: left; font-size: 12pt; font-weight: bold; border-bottom: 3px solid #e85d04;">
                SESIÓN ${sesNum}: ${cleanTitle} (60 MINUTOS)
              </th>
            </tr>
            <tr style="background-color: #e2e8f0; color: #0a2240;">
              <td style="padding: 8px 12px; font-size: 10pt;">
                <strong>🎯 Objetivo de la sesión:</strong> ${ses.objetivoSesion || 'Desarrollo de las habilidades motrices y la cooperación inclusiva.'}<br/>
                <strong>⚽ Materiales necesarios:</strong> ${(ses.materialesTotales && ses.materialesTotales.length > 0) ? ses.materialesTotales.join(', ') : 'Material convencional y alternativo de Educación Física'}
              </td>
            </tr>
          </table>
          ${fasesHtml}
        </div>
      `;
    }).join('');

    const fullWordHtml = `
      <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
      <head>
        <meta charset='utf-8'>
        <title>Sesiones EF - ${(tematica || 'Educacion_Fisica').replace(/[^a-zA-Z0-9]/g, '_')}</title>
        <style>
          @page { size: A4 portrait; margin: 1.5cm; }
          body { font-family: Arial, sans-serif; text-align: justify; hyphens: none; line-height: 1.5; color: #1e293b; background-color: #ffffff; }
          h1 { color: #0a2240; font-size: 18pt; font-weight: bold; text-align: center; margin-bottom: 4pt; }
          h2 { color: #e85d04; font-size: 12pt; font-weight: bold; text-align: center; margin-top: 0; margin-bottom: 14pt; }
          p, div, li { font-size: 10pt; color: #334155; text-align: justify; }
          table { width: 100%; border-collapse: collapse; }
        </style>
      </head>
      <body>
        ${renderOfficialDocumentHeaderHtml('PROGRAMACIÓN COMPLETA DE SESIONES EF', 'SESIONES-EF-2026')}
        <h1>PROGRAMACIÓN COMPLETA DE SESIONES DE EDUCACIÓN FÍSICA</h1>
        <h2>${curso} (${ciclo}) • Temática: ${tematica || 'General'} • ${numSesiones} Sesiones de 60 min</h2>
        <hr style="border: 1px solid #cbd5e1; margin-bottom: 16px;" />
        ${sessionsHtml}
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff', fullWordHtml], {
      type: 'application/msword;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Sesiones_EF_${(tematica || 'General').replace(/[^a-zA-Z0-9]/g, '_')}_${curso.replace(/[^a-zA-Z0-9]/g, '_')}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div id="step5-container" className="space-y-6">
      {/* Header card compact dark athletic */}
      <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-indigo-950 text-white rounded-2xl p-4 shadow-md border border-indigo-700/40 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-3 mb-1">
            <Calendar className="w-6 h-6 text-amber-400" />
            <h2 className="text-lg font-bold">Paso 5: Diseño de Sesiones de Aprendizaje (60 min)</h2>
          </div>
          <p className="text-indigo-100 text-xs max-w-2xl">
            Desarrollo de las <strong>{numSesiones} sesiones</strong> de Educación Física para {curso} ({ciclo}) basadas en la temática <strong>{tematica || 'General'}</strong>.
          </p>
        </div>

        {/* Action Button */}
        <button
          id="btn-generate-ai-sessions"
          onClick={handleGenerateSessionsAI}
          disabled={loadingAi}
          className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs transition shadow-lg border border-amber-300 hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50"
        >
          {loadingAi ? (
            <RefreshCw className="w-4 h-4 text-slate-950 animate-spin" />
          ) : (
            <Sparkles className="w-4 h-4 text-slate-950" />
          )}
          <span>
            {sesiones.length > 0 ? 'Volver a generar (IA)' : 'Generar Sesiones con IA'}
          </span>
        </button>
      </div>

      {/* ACCESO A GOOGLE DRIVE Y BASE DE DATOS DOCUMENTAL */}
      <div className="bg-white p-5 rounded-2xl border border-indigo-200 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center space-x-2.5">
            <div className="p-2.5 bg-indigo-50 text-indigo-700 rounded-xl">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="font-extrabold text-slate-900 text-sm">
                  Fuentes y Materiales Propios (Opcional)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800">
                  Opcional
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Si no conectas fuentes externas, <strong>la IA generará el 100% de las sesiones y juegos automáticamente</strong>. Si lo deseas, puedes vincular Google Drive o cargar tus propios archivos locales (Word, PDF, Excel).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="btn-open-google-drive-modal"
              onClick={() => setIsDriveModalOpen(true)}
              className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-indigo-900 hover:bg-indigo-800 text-white font-bold text-xs transition shadow-sm hover:shadow-md"
            >
              <FolderOpen className="w-4 h-4 text-amber-300" />
              <span>Abrir Mi Google Drive</span>
            </button>

            <button
              type="button"
              id="btn-open-excel-modal"
              onClick={() => setIsExcelModalOpen(true)}
              className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs transition shadow-sm hover:shadow-md border border-emerald-600"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-300" />
              <span>Banco de Juegos (Excel)</span>
            </button>

            <button
              type="button"
              id="btn-open-local-files-modal"
              onClick={() => setIsLocalFilesModalOpen(true)}
              className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs transition shadow-sm hover:shadow-md border border-amber-400"
            >
              <Upload className="w-4 h-4 text-slate-950" />
              <span>Cargar PDF / Word Local</span>
            </button>

            <button
              type="button"
              id="btn-clear-all-sources-bank"
              onClick={handleClearAllSourcesAndBank}
              className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs transition shadow-sm hover:shadow-md border border-red-500"
              title="Vaciar por completo el banco de juegos Excel, archivos Drive, tokens y fuentes"
            >
              <Trash2 className="w-4 h-4 text-red-200" />
              <span>Vaciar Banco y Fuentes</span>
            </button>
          </div>
        </div>

        <div className="p-3 bg-amber-50/80 border border-amber-200/90 rounded-xl text-amber-950 text-xs flex items-start space-x-2.5">
          <Sparkles className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <strong>Cumplimentación Automática por IA:</strong> Si la información extraída de tus archivos de Google Drive o Excel está sintetizada, parcial o le falta algún detalle, la IA Gemini la cumplimentará y desarrollará automáticamente al 100% estructurando los 4 apartados requeridos (1. Organización Espacial, 2. Roles de Alumnado, 3. Desarrollo y Reglas, 4. Variaciones DUA/Seguridad).
          </p>
        </div>

        {errorDrive && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 text-xs flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{errorDrive}</span>
          </div>
        )}

        {successDrive && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-semibold">{successDrive}</span>
          </div>
        )}

        {/* Selected Folder Banner and Documentation Text Area */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              Carpeta / Fuente de Google Drive Activa:
            </label>
            {selectedFolderName || driveFolderId ? (
              <div className="p-3 bg-indigo-50/80 border border-indigo-200 rounded-xl text-xs font-bold text-indigo-950 flex items-center justify-between">
                <div className="flex items-center space-x-2 truncate">
                  <Folder className="w-4 h-4 text-indigo-600 shrink-0 fill-indigo-200" />
                  <span className="truncate">{selectedFolderName || 'Carpeta Seleccionada'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsDriveModalOpen(true)}
                  className="text-[11px] text-indigo-700 hover:underline font-extrabold shrink-0"
                >
                  Cambiar
                </button>
              </div>
            ) : (
              <div
                onClick={() => setIsDriveModalOpen(true)}
                className="p-3.5 bg-slate-50 hover:bg-indigo-50/50 rounded-xl border border-dashed border-slate-300 text-xs text-slate-600 cursor-pointer transition flex items-center space-x-2"
              >
                <FolderOpen className="w-4 h-4 text-indigo-500 shrink-0" />
                <span>Haz clic para conectar tu Google Drive y elegir la carpeta con tus materiales de EF.</span>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-bold text-slate-700">
              Contenido y Fichas de Juegos Extraídos (utilizados por la IA):
            </label>
            <textarea
              rows={3}
              value={docText}
              onChange={(e) => {
                setDocText(e.target.value);
                if (setDriveDocumentationText) setDriveDocumentationText(e.target.value);
              }}
              placeholder="Los textos y fichas de juegos extraídos de tu Google Drive aparecerán aquí para alimentar el generador de sesiones..."
              className="w-full p-2.5 rounded-xl border border-slate-300 text-xs text-slate-800 bg-white focus:border-indigo-600"
            />
          </div>
        </div>

        {/* ACLARACIÓN DE ORIGEN Y PORCENTAJE (BASE DE DATOS VS IA GEMINI) */}
        <div className="p-4 bg-slate-900 text-white rounded-xl space-y-3 text-xs border border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 text-amber-400 font-extrabold text-xs uppercase tracking-wider">
              <Database className="w-4 h-4 text-amber-400" />
              <span>Aclaración Pedagógica del Origen del Contenido y Fuentes de las Sesiones</span>
            </div>
            {sesiones.length > 0 && (
              <span className="text-[11px] font-bold text-emerald-400 bg-emerald-950 px-2.5 py-0.5 rounded border border-emerald-800">
                Resultado Real Calculado
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div className="space-y-1.5 bg-slate-800/80 p-3 rounded-lg border border-slate-700 flex flex-col justify-between">
              <span className="font-bold text-slate-200 block">📁 Fuentes Específicas Utilizadas en las Sesiones:</span>
              {(fuentesUtilizadas.length > 0 ? fuentesUtilizadas : sourceFiles).length > 0 ? (
                <div className="max-h-[72px] overflow-y-auto pr-1 flex flex-wrap gap-1.5 pt-1 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-slate-800">
                  {(fuentesUtilizadas.length > 0 ? fuentesUtilizadas : sourceFiles).map((file, fIdx) => (
                    <span
                      key={fIdx}
                      className="inline-flex items-center space-x-1 px-2.5 py-1 bg-indigo-950 text-indigo-200 rounded-md text-[11px] font-semibold border border-indigo-700/50"
                    >
                      <FileText className="w-3 h-3 text-indigo-400 shrink-0" />
                      <span className="truncate max-w-[220px]">{file}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-slate-400 text-[11px] italic">
                  No se han seleccionado archivos específicos o no hay coincidencias de temática. Generado con IA Gemini.
                </p>
              )}
            </div>

            <div className="space-y-1.5 bg-slate-800/80 p-3 rounded-lg border border-slate-700">
              <span className="font-bold text-slate-200 block">📊 Distribución Proporcional de Actividades (Resultado Real):</span>
              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between items-center text-sky-400 font-bold">
                  <span>• Extraído de tu Base de Datos en Drive:</span>
                  <span className="bg-sky-950 px-2 py-0.5 rounded border border-sky-800">
                    {porcentajeDrive}%
                  </span>
                </div>
                <div className="flex justify-between items-center text-emerald-400 font-bold">
                  <span>• Banco Propio Crea-Ef ({BANCO_JUEGOS_PROPIO.length.toLocaleString('es-ES')} juegos) / Excel EF:</span>
                  <span className="bg-emerald-950 px-2 py-0.5 rounded border border-emerald-800">
                    {porcentajeBancoJuegos}%
                  </span>
                </div>
                <div className="flex justify-between items-center text-amber-300 font-bold">
                  <span>• Creado o Adaptado por IA Gemini LOMLOE:</span>
                  <span className="bg-amber-950 px-2 py-0.5 rounded border border-amber-800">
                    {porcentajeIA}%
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* SESSIONS CONTENT AREA */}
      {sesiones.length === 0 ? (
        <div className="bg-white p-10 rounded-2xl border border-dashed border-slate-300 text-center space-y-4">
          <FileSearch className="w-12 h-12 text-indigo-400 mx-auto" />
          <div>
            <h3 className="font-bold text-slate-800 text-base">Aún no se han generado las sesiones</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
              Haz clic en el botón superior <strong>"Generar Sesiones con IA"</strong>. La IA leerá la temática seleccionada y la carpeta de Google Drive si está cargada.
            </p>
          </div>
          <button
            onClick={handleGenerateSessionsAI}
            disabled={loadingAi}
            className="inline-flex items-center space-x-2 px-6 py-3 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-sm shadow-md transition disabled:opacity-50"
          >
            {loadingAi ? (
              <RefreshCw className="w-5 h-5 text-white animate-spin" />
            ) : (
              <Sparkles className="w-5 h-5" />
            )}
            <span>{loadingAi ? 'Generando Sesiones con IA...' : `Generar ${numSesiones} Sesiones con IA`}</span>
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Sessions Tabs Bar & Download Actions Toolbar (High Contrast Dark Theme) */}
          <div className="bg-slate-900 text-white rounded-xl border border-slate-800 p-3 shadow-md space-y-2.5">
            {/* Top Toolbar: Label & Compact Action Buttons on the Right */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <span className="text-xs font-black uppercase tracking-wider text-slate-300">
                  Sesiones de Trabajo
                </span>
                <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-950 text-indigo-300 border border-indigo-700">
                  {sesiones.length} sesiones
                </span>
              </div>

              {/* Compact Action Buttons */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {/* BOTÓN DESCARGAR CUADERNO DE PISTA (TODAS LAS SESIONES EN 1 FOLIO C/U) */}
                <button
                  type="button"
                  id="btn-download-all-sessions-notebook"
                  disabled={downloadingNotebook}
                  onClick={handleDownloadNotebook}
                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-[11px] transition shadow-2xs border border-amber-400 hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  title="Descargar Cuaderno de Pista completo: cada sesión en 1 carilla A4 lista para llevar al gimnasio o patio"
                >
                  {downloadingNotebook ? (
                    <RefreshCw className="w-3 h-3 text-slate-950 animate-spin" />
                  ) : (
                    <Printer className="w-3 h-3 text-slate-950" />
                  )}
                  <span>{downloadingNotebook ? 'Generando...' : '📋 Cuaderno (1 Folio/S. PDF)'}</span>
                </button>

                {/* INTERRUPTOR DE DIAGRAMAS / ESQUEMAS TÁCTICOS EN WORD (AHORRO DE TINTA Y PAPEL) */}
                <label
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-bold cursor-pointer select-none transition shadow-2xs ${
                    includeTacticalPitchInWord
                      ? 'bg-indigo-950 border-indigo-600 text-indigo-200'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                  }`}
                  title="Activa o desactiva los diagramas tácticos en el archivo Word para ahorrar papel y tinta al imprimir"
                >
                  <input
                    type="checkbox"
                    checked={includeTacticalPitchInWord}
                    onChange={(e) => setIncludeTacticalPitchInWord(e.target.checked)}
                    className="rounded text-indigo-500 focus:ring-indigo-500 w-3 h-3 cursor-pointer"
                  />
                  <span>{includeTacticalPitchInWord ? '📍 Con diagramas' : '🌱 Ahorro tinta'}</span>
                </label>

                {/* BOTÓN DESCARGAR TODAS LAS SESIONES EN WORD */}
                <button
                  type="button"
                  id="btn-download-all-sessions-word"
                  onClick={handleDownloadSessionsWord}
                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-600 text-white font-bold text-[11px] transition shadow-2xs border border-blue-600 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
                  title="Descargar todas las sesiones en un documento Word (.doc) editable con formato completo"
                >
                  <FileSpreadsheet className="w-3 h-3 text-amber-300" />
                  <span>Descargar Word (.doc)</span>
                </button>
              </div>
            </div>

            {/* Dedicated Full-Width Sessions Scroll Track with Generous Scroll & Chevron Buttons */}
            <div className="relative flex items-center gap-1.5 pt-1 border-t border-slate-800">
              <button
                type="button"
                onClick={() => scrollSessionsTrack('left')}
                aria-label="Desplazar sesiones a la izquierda"
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 hover:text-white text-slate-300 transition border border-slate-700 shrink-0 cursor-pointer"
                title="Desplazar a la izquierda"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div
                ref={sessionsTrackRef}
                className="flex space-x-2 overflow-x-auto py-1 scroll-smooth scrollbar-medium flex-1 min-w-0"
              >
                {sesiones.map((ses, idx) => (
                  <button
                    key={idx}
                    id={`tab-sesion-${idx + 1}`}
                    onClick={() => setActiveSessionIndex(idx)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition shrink-0 flex items-center space-x-1.5 border cursor-pointer ${
                      activeSessionIndex === idx
                        ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-sm font-black ring-2 ring-amber-400/30'
                        : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    <span>Sesión {idx + 1}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded font-extrabold ${
                        activeSessionIndex === idx ? 'bg-slate-950 text-amber-400' : 'bg-slate-900 text-slate-400'
                      }`}
                    >
                      {ses.duracionTotalMin || 60} min
                    </span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => scrollSessionsTrack('right')}
                aria-label="Desplazar sesiones a la derecha"
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 hover:text-white text-slate-300 transition border border-slate-700 shrink-0 cursor-pointer"
                title="Desplazar a la derecha"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Active Session Details */}
          {sesiones[activeSessionIndex] && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-6">
              {/* Session Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div className="space-y-1">
                  <div className="flex items-center space-x-2">
                    <span className="bg-indigo-900 text-white font-extrabold text-xs px-2.5 py-1 rounded-lg">
                      Sesión {activeSessionIndex + 1} de {numSesiones}
                    </span>
                    <span className="text-xs text-indigo-700 font-bold bg-indigo-50 px-2 py-0.5 rounded">
                      {modeloEstructura}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <input
                      type="text"
                      value={sesiones[activeSessionIndex].titulo}
                      onChange={(e) => {
                        const copy = [...sesiones];
                        copy[activeSessionIndex].titulo = e.target.value;
                        setSesiones(copy);
                      }}
                      placeholder="Título de la sesión..."
                      className="text-lg font-bold text-slate-900 w-full sm:w-auto min-w-[280px] max-w-xl px-3 py-1 border border-slate-200 hover:border-slate-300 focus:border-indigo-600 rounded-lg transition"
                    />
                    <button
                      type="button"
                      disabled={enrichingSession}
                      onClick={handleEnrichFullSession}
                      className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 text-slate-950 text-xs font-black transition shadow-xs border border-amber-300 disabled:opacity-50 shrink-0"
                      title="Botón de emergencia: Si la sesión requiere reparación o mejora de algún juego, la IA la autocompletará y elaborará"
                    >
                      {enrichingSession ? (
                        <RefreshCw className="w-3.5 h-3.5 text-slate-950 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-slate-950" />
                      )}
                      <span>{enrichingSession ? 'Completando...' : '⚡ Completar / Enriquecer Sesión con IA (Emergencia)'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingRubric}
                      onClick={() => handleDownloadSessionRubric(activeSessionIndex)}
                      className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-black transition shadow-xs border border-indigo-700 disabled:opacity-50 shrink-0"
                    >
                      {downloadingRubric ? (
                        <RefreshCw className="w-3.5 h-3.5 text-amber-300 animate-spin" />
                      ) : (
                        <FileCheck className="w-3.5 h-3.5 text-amber-300" />
                      )}
                      <span>📋 Descargar Rúbrica de Evaluación (4 Niveles) de esta Sesión</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingSheet}
                      onClick={() => handleDownloadSheet(activeSessionIndex)}
                      className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black transition shadow-xs border border-amber-500 disabled:opacity-50 shrink-0 hover:scale-[1.02] active:scale-[0.98]"
                      title="Descargar esta sesión en un único folio A4 (Diario de Pista)"
                    >
                      {downloadingSheet ? (
                        <RefreshCw className="w-3.5 h-3.5 text-slate-950 animate-spin" />
                      ) : (
                        <Printer className="w-3.5 h-3.5 text-slate-950" />
                      )}
                      <span>📄 Ficha de Pista en 1 Folio (PDF)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTacticalPitchInCards((prev) => !prev)}
                      className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition shadow-xs border shrink-0 ${
                        showTacticalPitchInCards
                          ? 'bg-slate-100 text-slate-800 hover:bg-slate-200 border-slate-300'
                          : 'bg-emerald-50 text-emerald-950 hover:bg-emerald-100 border-emerald-300'
                      }`}
                      title="Oculta o muestra los diagramas tácticos en pantalla para una vista limpia y compacta"
                    >
                      <span>{showTacticalPitchInCards ? '👁️ Ocultar diagramas en pantalla' : '👁️ Mostrar diagramas en pantalla'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
                    <span className="font-bold text-slate-700 block">📦 Materiales necesarios:</span>
                    <p className="text-slate-600 font-medium mt-0.5">
                      {sesiones[activeSessionIndex].materialesTotales?.join(', ') || 'Material habitual de EF'}
                    </p>
                  </div>

                  <div className="bg-emerald-50/70 p-3 rounded-xl border border-emerald-200 text-xs flex items-center justify-between">
                    <div>
                      <span className="font-extrabold text-emerald-950 block">⏱️ Tiempo de Compromiso Motor (TCM):</span>
                      <p className="text-emerald-800 text-[11px] mt-0.5 font-semibold">
                        {(() => {
                          const numFases = sesiones[activeSessionIndex].fases?.length || 4;
                          const tcm = Math.min(85, Math.max(50, 95 - numFases * 5));
                          return `Estimado: ~${tcm}% de práctica activa (${numFases <= 4 ? 'Estructura ágil y dinámica' : 'Múltiples fases'})`;
                        })()}
                      </p>
                    </div>
                    <span className="text-xs font-black bg-emerald-200 text-emerald-950 px-2.5 py-1 rounded-lg shrink-0">
                      {Math.min(85, Math.max(50, 95 - (sesiones[activeSessionIndex].fases?.length || 4) * 5))}%
                    </span>
                  </div>
                </div>
              </div>

              {/* Fases / Actividades (Chronogram) */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-bold text-slate-800 text-sm flex items-center space-x-2">
                      <Clock className="w-4 h-4 text-indigo-700" />
                      <span>Desarrollo y Secuencia de Fases de la Sesión (60 Minutos)</span>
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      En la parte principal de 40 min se recomiendan al menos 2 juegos o actividades para dinamizar la sesión.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowManualActivityModal(true)}
                      className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-black transition shadow-xs border border-slate-300"
                    >
                      <Plus className="w-4 h-4 text-slate-950" />
                      <span>➕ Añadir Actividad Manual</span>
                    </button>
                  </div>
                </div>

                {/* MANUAL ACTIVITY FORM BOX */}
                {showManualActivityModal && (
                  <div className="p-5 bg-indigo-50/90 border-2 border-indigo-300 rounded-2xl shadow-md space-y-4 transition animate-fadeIn">
                    <div className="flex items-center justify-between border-b border-indigo-200 pb-2">
                      <h5 className="font-extrabold text-indigo-950 text-xs flex items-center space-x-2">
                        <Plus className="w-4 h-4 text-indigo-700" />
                        <span>Añadir Nueva Actividad o Juego Manual a la Sesión {activeSessionIndex + 1}</span>
                      </h5>
                      <button
                        type="button"
                        onClick={() => setShowManualActivityModal(false)}
                        className="text-xs font-bold text-slate-500 hover:text-slate-800"
                      >
                        ✕ Cancelar
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="space-y-1">
                        <label className="font-bold text-slate-800 block">Parte / Fase de la Sesión:</label>
                        <select
                          value={manualPart}
                          onChange={(e) => setManualPart(e.target.value)}
                          className="w-full p-2 rounded-xl border border-indigo-200 bg-white font-bold text-slate-800"
                        >
                          <option value="Calentamiento / Inicio">Calentamiento / Inicio (10 min)</option>
                          <option value="Parte Principal / Práctica">Parte Principal / Práctica (40 min)</option>
                          <option value="Vuelta a la Calma / Reflexión">Vuelta a la Calma / Reflexión (10 min)</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="font-bold text-slate-800 block">Título de la Actividad / Juego:</label>
                        <input
                          type="text"
                          value={manualTitle}
                          onChange={(e) => setManualTitle(e.target.value)}
                          placeholder="Ej: Juego de los Pañuelitos Colectivo..."
                          className="w-full p-2 rounded-xl border border-indigo-200 bg-white font-bold text-slate-900"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="font-bold text-slate-800 block">Duración Estimada (min):</label>
                        <input
                          type="number"
                          min={5}
                          max={40}
                          value={manualDuration}
                          onChange={(e) => setManualDuration(parseInt(e.target.value) || 15)}
                          className="w-full p-2 rounded-xl border border-indigo-200 bg-white font-bold text-slate-900"
                        />
                      </div>
                    </div>

                    <div className="space-y-1 text-xs">
                      <label className="font-bold text-slate-800 block">
                        Explicación:
                      </label>
                      <textarea
                        rows={4}
                        value={manualDev}
                        onChange={(e) => setManualDev(e.target.value)}
                        placeholder="Terreno de juego: Media pista 20x15m con conos...&#10;Roles: 4 atacantes con peto amarillo y defensores...&#10;Desarrollo del juego: Explicación concisa de la dinámica motriz...&#10;Normas: Reglas directas y faltas...&#10;Variaciones: Variantes para aumentar/disminuir dificultad..."
                        className="w-full p-3 rounded-xl border border-indigo-200 bg-white text-slate-800 leading-relaxed font-medium"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <div className="text-[11px] text-slate-500 font-medium">
                        Se insertará automáticamente en la Sesión {activeSessionIndex + 1}.
                      </div>
                      <button
                        type="button"
                        onClick={handleSaveManualActivity}
                        disabled={!manualTitle.trim()}
                        className="px-5 py-2 bg-indigo-900 hover:bg-indigo-800 text-white rounded-xl text-xs font-extrabold transition shadow-sm disabled:opacity-50"
                      >
                        Guardar Actividad
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-6">
                  {/* Render phases grouped logically */}
                  {(() => {
                    const currentFases = sesiones[activeSessionIndex].fases || [];
                    const warmupFases = currentFases.map((f, i) => ({ ...f, origIdx: i })).filter((f) => f.fase.includes('Inicio') || f.fase.includes('Calentamiento'));
                    const mainFases = currentFases.map((f, i) => ({ ...f, origIdx: i })).filter((f) => f.fase.includes('Principal') || f.fase.includes('Práctica'));
                    const coolFases = currentFases.map((f, i) => ({ ...f, origIdx: i })).filter((f) => f.fase.includes('Calma') || f.fase.includes('Reflexión') || f.fase.includes('Cierre'));
                    const otherFases = currentFases.map((f, i) => ({ ...f, origIdx: i })).filter((f) => 
                      !f.fase.includes('Inicio') && !f.fase.includes('Calentamiento') &&
                      !f.fase.includes('Principal') && !f.fase.includes('Práctica') &&
                      !f.fase.includes('Calma') && !f.fase.includes('Reflexión') && !f.fase.includes('Cierre')
                    );

                    const renderActivityCard = (fase: ActividadEnSesion & { origIdx: number }, showFaseHeader = true, gameLabel?: string) => {
                      const fIdx = fase.origIdx;
                      return (
                        <div
                          key={fIdx}
                          className="p-5 rounded-2xl border border-slate-200 bg-white hover:border-indigo-300 transition shadow-2xs space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                            <div className="flex items-center space-x-2 w-full sm:w-auto">
                              {showFaseHeader ? (
                                <input
                                  type="text"
                                  value={fase.fase}
                                  onChange={(e) => {
                                    const copy = [...sesiones];
                                    copy[activeSessionIndex].fases[fIdx].fase = e.target.value;
                                    setSesiones(copy);
                                  }}
                                  className="text-xs font-bold bg-indigo-900 text-white px-3 py-1.5 rounded-lg w-full sm:w-auto focus:ring-1 focus:ring-amber-400 outline-none"
                                  placeholder="Nombre de la fase"
                                />
                              ) : (
                                <span className="text-xs font-black bg-indigo-100 text-indigo-950 px-3 py-1 rounded-lg border border-indigo-200">
                                  {gameLabel || `Actividad ${fIdx + 1}`}
                                </span>
                              )}

                              <div className="flex items-center space-x-1 bg-amber-50 text-amber-950 text-xs font-extrabold px-2.5 py-1 rounded-lg border border-amber-200 shrink-0">
                                <Clock className="w-3.5 h-3.5 text-amber-600" />
                                <input
                                  type="number"
                                  min={5}
                                  max={45}
                                  value={fase.duracionMin}
                                  onChange={(e) =>
                                    handleUpdateFase(activeSessionIndex, fIdx, 'duracionMin', e.target.value)
                                  }
                                  className="w-10 bg-transparent text-center font-black text-amber-950 focus:outline-none"
                                />
                                <span>min</span>
                              </div>

                              {/* Badge de Origen Documental vs Banco Propio Crea-Ef vs IA */}
                              {(fase as any).origen === 'documento' ? (
                                <span className="text-[10px] font-black bg-emerald-100 text-emerald-950 border border-emerald-300 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0">
                                  <span>📂</span>
                                  <span>De tu documento</span>
                                </span>
                              ) : (fase as any).origen === 'banco' ? (
                                <span className="text-[10px] font-black bg-sky-100 text-sky-950 border border-sky-300 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0">
                                  <span>🏛️</span>
                                  <span>Banco Crea-Ef</span>
                                </span>
                              ) : (
                                <span className="text-[10px] font-black bg-indigo-50 text-indigo-900 border border-indigo-200 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0">
                                  <span>✨</span>
                                  <span>Propuesta IA</span>
                                </span>
                              )}

                              {/* Badge de Nivel de Dificultad (Progresión Motriz 1-5) */}
                              {typeof fase.nivelDificultad === 'number' && fase.nivelDificultad >= 1 && (
                                <span
                                  className={`text-[10px] font-black px-2 py-0.5 rounded-full border flex items-center space-x-1 shrink-0 ${
                                    fase.nivelDificultad <= 2
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                      : fase.nivelDificultad === 3
                                      ? 'bg-amber-50 text-amber-900 border-amber-300'
                                      : 'bg-rose-50 text-rose-900 border-rose-300'
                                  }`}
                                  title={fase.evolucionPedagogica || `Complejidad motriz/táctica: ${fase.nivelDificultad} sobre 5`}
                                >
                                  <span>📈</span>
                                  <span>Nivel {Math.min(5, Math.max(1, Math.round(fase.nivelDificultad)))}/5</span>
                                </span>
                              )}

                              {/* Badge si contiene letra de canción */}
                              {/🎵|canci[oó]n|letra/i.test(fase.descripcion || '') && (
                                <span className="text-[10px] font-black bg-pink-100 text-pink-950 border border-pink-300 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0">
                                  <span>🎵</span>
                                  <span>Canción / Letra</span>
                                </span>
                              )}

                              {/* Descarga rápida de Tarjetas DUA */}
                              {(/dua|inclusi[oó]n/i.test(fase.descripcion || '') || (Array.isArray(fase.materiales) && fase.materiales.some((m) => /dua/i.test(m)))) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    downloadDuaCardsPdf();
                                  }}
                                  title="Descargar Baraja de Tarjetas DUA en PDF listo para imprimir"
                                  className="text-[10px] font-black bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0 transition"
                                >
                                  <span>📥</span>
                                  <span>Tarjetas DUA (PDF)</span>
                                </button>
                              )}

                              {/* Descarga rápida de Tarjetas Acrosport */}
                              {(/acrosport|pir[aá]mide/i.test(fase.descripcion || '') || /acrosport|pir[aá]mide/i.test(fase.nombreJuego || '') || (Array.isArray(fase.materiales) && fase.materiales.some((m) => /acrosport/i.test(m)))) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    downloadAcrosportCardsPdf();
                                  }}
                                  title="Descargar Fichas y Pirámides de Acrosport en PDF listo para imprimir"
                                  className="text-[10px] font-black bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-full flex items-center space-x-1 shrink-0 transition"
                                >
                                  <span>📥</span>
                                  <span>Figuras Acrosport (PDF)</span>
                                </button>
                              )}
                            </div>

                            <div className="flex items-center space-x-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSwapGameFromBanco(activeSessionIndex, fIdx)}
                                className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200 text-[10px] font-extrabold transition cursor-pointer"
                                title="Sustituir este juego al instante por otro del Banco Propio Crea-Ef (sin gastar IA)"
                              >
                                <RefreshCw className="w-3 h-3 text-sky-700" />
                                <span className="hidden sm:inline">Cambiar (Banco)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteFase(activeSessionIndex, fIdx)}
                                className="text-slate-400 hover:text-red-600 transition p-1 rounded-lg hover:bg-red-50 cursor-pointer"
                                title="Eliminar actividad"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          {/* Título Destacado del Juego (Opción 1: Título Grande con Barra Lateral Ámbar) */}
                          <div className="space-y-3">
                            <div className="border-l-4 border-amber-500 bg-slate-50/80 p-2.5 rounded-r-xl border-y border-r border-slate-200">
                              <label className="block text-[11px] font-black uppercase tracking-wider text-amber-900 mb-1">
                                🏷️ Nombre del Juego / Actividad:
                              </label>
                              <input
                                type="text"
                                value={fase.nombreJuego}
                                onChange={(e) =>
                                  handleUpdateFase(activeSessionIndex, fIdx, 'nombreJuego', e.target.value)
                                }
                                className="w-full font-black text-indigo-950 text-base sm:text-lg px-3 py-1.5 bg-white border border-slate-300 rounded-lg focus:border-indigo-600 focus:ring-1 focus:ring-amber-400 outline-none shadow-2xs uppercase tracking-wide"
                                placeholder="Nombre del Juego..."
                              />
                              {fase.evolucionPedagogica && (
                                <p className="mt-1.5 text-[11px] font-semibold text-indigo-900 bg-indigo-50/90 border border-indigo-200/80 rounded-lg px-2.5 py-1 flex items-center gap-1.5">
                                  <span className="shrink-0">↗️</span>
                                  <span><strong>Progresión:</strong> {fase.evolucionPedagogica}</span>
                                </p>
                              )}
                            </div>

                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <label className="block text-xs font-bold text-slate-700">
                                  Ficha del Juego (5 Apartados Concisos):
                                </label>
                                <span className="text-[10px] text-slate-500 font-medium italic">
                                  Terreno • Roles • Desarrollo • Normas • Variaciones
                                </span>
                              </div>
                              <textarea
                                rows={5}
                                value={fase.descripcion}
                                onChange={(e) =>
                                  handleUpdateFase(activeSessionIndex, fIdx, 'descripcion', e.target.value)
                                }
                                onBlur={(e) => {
                                  const formatted = formatGameDescription(e.target.value);
                                  if (formatted !== e.target.value) {
                                    handleUpdateFase(activeSessionIndex, fIdx, 'descripcion', formatted);
                                  }
                                }}
                                className="w-full text-xs leading-relaxed font-medium text-slate-800 p-3.5 border border-slate-300 rounded-xl focus:border-indigo-600 bg-slate-50/50 shadow-2xs resize-y"
                                placeholder="Terreno de juego: Media pista polideportiva 20x15m con conos...&#10;Roles: 4 atacantes con peto amarillo y defensores...&#10;Desarrollo del juego: Explicación concisa y directa de la dinámica motriz...&#10;Normas: Reglas claras y directas en viñetas...&#10;Variaciones: 1 o 2 variantes prácticas..."
                              />
                            </div>

                            {/* Esquema Táctico Vectorial del Juego (Propuesta A) */}
                            {showTacticalPitchInCards && (
                              <div className="pt-1">
                                <div className="text-[11px] font-black text-slate-700 flex items-center space-x-1.5 mb-1.5">
                                  <span className="text-amber-500">📍</span>
                                  <span>Disposición Táctica en Pista (Generada automát. sin coste de tokens):</span>
                                </div>
                                <div dangerouslySetInnerHTML={{ __html: getTacticalPitchHtml(detectPitchType(fase.descripcion, fase.nombreJuego), fase.nombreJuego, fase.esquemaTactico, fase.descripcion) }} />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div className="space-y-5">
                        {/* 1. CALENTAMIENTO / INICIO */}
                        {warmupFases.length > 0 && (
                          <div className="space-y-2">
                            <div className="text-xs font-extrabold text-indigo-950 uppercase tracking-wider flex items-center space-x-2 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-200/80">
                              <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 inline-block" />
                              <span>Fase 1: Calentamiento / Activación Inicial (10 min)</span>
                            </div>
                            {warmupFases.map((f) => renderActivityCard(f, true))}
                          </div>
                        )}

                        {/* 2. PARTE PRINCIPAL / PRÁCTICA (40 MIN TOTAL - AGRUPADO SIN REPETIR NOMENCLATURA) */}
                        {mainFases.length > 0 && (
                          <div className="p-5 rounded-2xl border-2 border-indigo-300 bg-gradient-to-b from-indigo-50/70 to-slate-50/50 shadow-xs space-y-4">
                            <div className="flex flex-wrap items-center justify-between border-b border-indigo-200 pb-2.5 gap-2">
                              <div>
                                <h5 className="font-extrabold text-indigo-950 text-sm flex items-center space-x-2">
                                  <span className="px-3 py-1 bg-indigo-900 text-white rounded-lg text-xs font-black">
                                    PARTE PRINCIPAL / PRÁCTICA
                                  </span>
                                  <span>40 Minutos Totales</span>
                                </h5>
                                <p className="text-[11px] text-indigo-900 font-medium mt-1">
                                  Consta de {mainFases.length} juegos/actividades principales secuenciados ({mainFases.reduce((acc, curr) => acc + (curr.duracionMin || 0), 0)} min asignados).
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={() => {
                                  setManualPart('Parte Principal / Práctica');
                                  setShowManualActivityModal(true);
                                }}
                                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-bold transition shadow-2xs"
                              >
                                <Plus className="w-3.5 h-3.5 text-amber-400" />
                                <span>+ Añadir Juego a la Parte Principal</span>
                              </button>
                            </div>

                            <div className="space-y-4">
                              {mainFases.map((f, mIdx) => renderActivityCard(f, false, `Juego ${mIdx + 1} (${f.duracionMin} min)`))}
                            </div>
                          </div>
                        )}

                        {/* 3. VUELTA A LA CALMA / REFLEXIÓN */}
                        {coolFases.length > 0 && (
                          <div className="space-y-2">
                            <div className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center space-x-2 bg-slate-100 px-3 py-1.5 rounded-lg border border-slate-300">
                              <span className="w-2.5 h-2.5 rounded-full bg-slate-600 inline-block" />
                              <span>Fase Final: Vuelta a la Calma y Reflexión (10 min)</span>
                            </div>
                            {coolFases.map((f) => renderActivityCard(f, true))}
                          </div>
                        )}

                        {/* OTRAS FASES */}
                        {otherFases.length > 0 && (
                          <div className="space-y-2">
                            {otherFases.map((f) => renderActivityCard(f, true))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Navigation Footer */}
      <div className="flex items-center justify-between pt-2">
        <button
          id="btn-step5-prev"
          onClick={onPrev}
          className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-sm transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Anterior: Metodología</span>
        </button>

        <button
          id="btn-step5-next"
          onClick={onNext}
          className="inline-flex items-center space-x-2 px-6 py-3 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-sm shadow-md transition"
        >
          <span>Siguiente: Producto Final / Reto</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
      {/* Google Drive Selector Modal */}
      <GoogleDriveSelectorModal
        isOpen={isDriveModalOpen}
        onClose={() => setIsDriveModalOpen(false)}
        onSelectFolderAndContent={handleDriveImport}
      />

      {/* Excel Game Database Modal */}
      <ExcelGameDatabaseModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        sesiones={sesiones}
        setSesiones={setSesiones}
        activeSessionIndex={activeSessionIndex}
        onGamesCleared={handleClearAllSourcesAndBank}
        onGamesImportedForAI={(importedText) => {
          const newDocText = docText ? `${docText}\n\n--- BANCO DE JUEGOS DESDE EXCEL ---\n${importedText}` : `--- BANCO DE JUEGOS DESDE EXCEL ---\n${importedText}`;
          setDocText(newDocText);
          if (setDriveDocumentationText) setDriveDocumentationText(newDocText);
          updatePBanco(35);
          const newDriveP = porcentajeDrive > 20 ? porcentajeDrive - 15 : porcentajeDrive;
          updatePDrive(newDriveP);
          updatePIA(Math.max(10, 100 - newDriveP - 35));
          if (!sourceFiles.includes('Banco de Juegos EF (Excel)')) {
            setSourceFiles((prev) => [...prev, 'Banco de Juegos EF (Excel)']);
          }
        }}
      />

      {/* Local Files Modal (PDF, Word, Excel, TXT) */}
      <LocalFilesModal
        isOpen={isLocalFilesModalOpen}
        onClose={() => setIsLocalFilesModalOpen(false)}
        onAddLocalDocumentation={handleAddLocalDocumentation}
      />

      {/* Generation Progress Modal (IA) */}
      <GenerationProgressModal
        isOpen={isProgressModalOpen}
        type={progressModalType}
        customTitle={progressModalTitle}
        customSubtitle={progressModalSubtitle}
        isFinished={progressModalFinished}
        error={progressModalError}
        onClose={() => {
          setIsProgressModalOpen(false);
          setProgressModalError(null);
        }}
      />
    </div>
  );
};
