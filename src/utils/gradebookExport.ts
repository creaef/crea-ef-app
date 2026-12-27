import * as XLSX from 'xlsx';
import { ElementoRubrica, InstrumentoEvaluacion } from '../types';

export interface GradebookExportOptions {
  tematica: string;
  curso?: string;
  rubrica: ElementoRubrica[];
  instrumentos?: InstrumentoEvaluacion[];
  criteriosSeleccionados?: string[];
}

function sanitizeFilename(name: string): string {
  return (name || 'SdA_EF')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'SdA_EF';
}

function getLevelDescriptor(elem: ElementoRubrica, index: number, keywords: string[]): string {
  if (!elem.niveles || elem.niveles.length === 0) return '';
  if (elem.niveles[index]?.descriptor) return elem.niveles[index].descriptor;
  const match = elem.niveles.find((n) =>
    keywords.some((k) => (n.nivel || '').toLowerCase().includes(k))
  );
  return match?.descriptor || '';
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (str.includes(';') || str.includes('"') || str.includes(',')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function computeEvenWeights(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(10000 / count) / 100;
  const weights = Array(count).fill(base);
  const diff = Math.round((100 - base * count) * 100) / 100;
  weights[weights.length - 1] = Math.round((weights[weights.length - 1] + diff) * 100) / 100;
  return weights;
}

/**
 * Descarga un archivo CSV (UTF-8 con BOM y separador ";") con la rúbrica
 * estructurada para importación directa en Additio App, iDoceo o Microsoft Excel.
 */
export function downloadRubricCsv({
  tematica,
  rubrica,
  criteriosSeleccionados = [],
}: GradebookExportOptions): boolean {
  const rowsData: ElementoRubrica[] =
    rubrica && rubrica.length > 0
      ? rubrica
      : criteriosSeleccionados.map((cod) => ({
          criterioCodigo: cod,
          criterioTexto: `Criterio ${cod}`,
          niveles: [
            { nivel: 'Iniciado (1-4)', descriptor: 'Ejecuta con apoyo constante y necesita reforzar los patrones básicos.' },
            { nivel: 'En proceso (5-6)', descriptor: 'Aplica las consignas básicas con supervisión ocasional.' },
            { nivel: 'Conseguido (7-8)', descriptor: 'Resuelve las tareas motrices con autonomía y respeto a las normas.' },
            { nivel: 'Excelente (9-10)', descriptor: 'Domina, coopera activamente y propone soluciones creativas.' },
          ],
        }));

  if (rowsData.length === 0) return false;

  const weights = computeEvenWeights(rowsData.length);
  const header = [
    'Criterio / Item',
    'Descripcion del criterio',
    'Peso (%)',
    'Iniciado (1-4)',
    'En proceso (5-6)',
    'Conseguido (7-8)',
    'Excelente (9-10)',
  ];

  const csvRows = [
    header.map(escapeCsvCell).join(';'),
    ...rowsData.map((elem, idx) =>
      [
        elem.criterioCodigo || `Criterio ${idx + 1}`,
        elem.criterioTexto || '',
        weights[idx],
        getLevelDescriptor(elem, 0, ['iniciado', '1-4', 'inicial']),
        getLevelDescriptor(elem, 1, ['proceso', '5-6']),
        getLevelDescriptor(elem, 2, ['conseguido', '7-8', 'adquirido']),
        getLevelDescriptor(elem, 3, ['excelente', '9-10', 'avanzado']),
      ]
        .map(escapeCsvCell)
        .join(';')
    ),
  ];

  // BOM UTF-8 (\uFEFF) para conservar tildes y eñes en Excel, iDoceo y Additio
  const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Rubrica_iDoceo_Additio_${sanitizeFilename(tematica)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return true;
}

/**
 * Descarga un libro Excel (.xlsx) con 3 hojas optimizadas para iDoceo y Additio:
 * 1. Rubrica_iDoceo_Additio (descriptores + ponderación + escala numérica)
 * 2. Cuaderno_Clase (lista lista para pegar alumnos con columnas de criterios)
 * 3. Instrumentos (resumen de herramientas evaluativas)
 */
export function downloadGradebookXlsx({
  tematica,
  curso = '',
  rubrica,
  instrumentos = [],
  criteriosSeleccionados = [],
}: GradebookExportOptions): boolean {
  const rowsData: ElementoRubrica[] =
    rubrica && rubrica.length > 0
      ? rubrica
      : criteriosSeleccionados.map((cod) => ({
          criterioCodigo: cod,
          criterioTexto: `Criterio ${cod}`,
          niveles: [
            { nivel: 'Iniciado (1-4)', descriptor: 'Ejecuta con apoyo constante y necesita reforzar los patrones básicos.' },
            { nivel: 'En proceso (5-6)', descriptor: 'Aplica las consignas básicas con supervisión ocasional.' },
            { nivel: 'Conseguido (7-8)', descriptor: 'Resuelve las tareas motrices con autonomía y respeto a las normas.' },
            { nivel: 'Excelente (9-10)', descriptor: 'Domina, coopera activamente y propone soluciones creativas.' },
          ],
        }));

  if (rowsData.length === 0 && instrumentos.length === 0) return false;

  const wb = XLSX.utils.book_new();
  const weights = computeEvenWeights(rowsData.length);

  // Hoja 1: Rúbrica lista para importar en iDoceo / Additio
  const rubricHeader = [
    ['RÚBRICA COMPATIBLE CON iDOCEO / ADDITIO', '', '', '', '', '', ''],
    [`SdA: ${tematica}`, curso ? `Curso: ${curso}` : '', 'Escala sugerida: 2.5 | 5.5 | 7.5 | 9.5', '', '', '', ''],
    [
      'Criterio / Ítem',
      'Descripción del Criterio',
      'Peso (%)',
      'Iniciado (1-4) [2.5]',
      'En proceso (5-6) [5.5]',
      'Conseguido (7-8) [7.5]',
      'Excelente (9-10) [9.5]',
    ],
  ];

  const rubricRows = rowsData.map((elem, idx) => [
    elem.criterioCodigo || `Criterio ${idx + 1}`,
    elem.criterioTexto || '',
    weights[idx],
    getLevelDescriptor(elem, 0, ['iniciado', '1-4', 'inicial']),
    getLevelDescriptor(elem, 1, ['proceso', '5-6']),
    getLevelDescriptor(elem, 2, ['conseguido', '7-8', 'adquirido']),
    getLevelDescriptor(elem, 3, ['excelente', '9-10', 'avanzado']),
  ]);

  const wsRubric = XLSX.utils.aoa_to_sheet([...rubricHeader, ...rubricRows]);
  wsRubric['!cols'] = [
    { wch: 16 },
    { wch: 36 },
    { wch: 10 },
    { wch: 34 },
    { wch: 34 },
    { wch: 34 },
    { wch: 34 },
  ];
  XLSX.utils.book_append_sheet(wb, wsRubric, 'Rubrica_iDoceo_Additio');

  // Hoja 2: Plantilla de Cuaderno de Clase importable
  const classCols = rowsData.map((elem, idx) => `${elem.criterioCodigo || `C${idx + 1}`} (${weights[idx]}%)`);
  const classHeader = [
    'Apellidos',
    'Nombre',
    'Grupo / Curso',
    ...classCols,
    'Nota Final (0-10)',
    'Observaciones',
  ];
  const sampleStudentRows = [
    ['(Ejemplo) García López', 'Ana', curso || '', ...rowsData.map(() => ''), '', ''],
    ['(Ejemplo) Martínez Ruiz', 'Hugo', curso || '', ...rowsData.map(() => ''), '', ''],
  ];
  const wsClass = XLSX.utils.aoa_to_sheet([classHeader, ...sampleStudentRows]);
  wsClass['!cols'] = [
    { wch: 24 },
    { wch: 16 },
    { wch: 14 },
    ...classCols.map(() => ({ wch: 16 })),
    { wch: 16 },
    { wch: 28 },
  ];
  XLSX.utils.book_append_sheet(wb, wsClass, 'Cuaderno_Clase');

  // Hoja 3: Resumen de instrumentos de evaluación
  const instHeader = [['Instrumento', 'Descripción', 'Momento / Aplicación', 'Ítems / Indicadores']];
  const instRows = instrumentos.map((inst) => [
    inst.tipo || inst.nombre || 'Instrumento',
    inst.descripcion || '',
    inst.aplicacion || '',
    Array.isArray(inst.itemsOIndicadores) ? inst.itemsOIndicadores.join(' | ') : '',
  ]);
  const wsInst = XLSX.utils.aoa_to_sheet(
    instRows.length > 0 ? [...instHeader, ...instRows] : [...instHeader, ['Rúbrica Criterial', 'Evaluación competencial por niveles', 'Durante y al final de la SdA', '']]
  );
  wsInst['!cols'] = [{ wch: 24 }, { wch: 42 }, { wch: 26 }, { wch: 46 }];
  XLSX.utils.book_append_sheet(wb, wsInst, 'Instrumentos');

  XLSX.writeFile(wb, `Evaluacion_iDoceo_Additio_${sanitizeFilename(tematica)}.xlsx`);
  return true;
}
