import bancoRaw from '../data/bancoJuegosPropio.json';

export interface JuegoBancoPropio {
  id: string;
  nombre: string;
  ciclos: string[];
  faseIdeal: 'Calentamiento' | 'Principal' | 'Vuelta a la Calma';
  tags: string[];
  bloqueLOMLOE: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
  nivelDificultad: number;
  sinMaterial: boolean;
  alternativo: boolean;
  descripcion: string;
  organizacion?: string;
  lugar?: string;
  reglas?: string;
  variantes?: string;
  dua?: string;
  materiales: string[];
}

export const BANCO_JUEGOS_PROPIO: JuegoBancoPropio[] = bancoRaw as JuegoBancoPropio[];

function normalize(str: string): string {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set([
  'de', 'la', 'el', 'los', 'las', 'en', 'con', 'para', 'por', 'del', 'una', 'uno', 'unos', 'unas',
  'que', 'como', 'sobre', 'entre', 'mas', 'sus', 'sin', 'al', 'lo', 'se', 'ef', 'educacion', 'fisica',
  'juegos', 'juego', 'actividad', 'actividades', 'primaria', 'ciclo', 'curso', 'sda', 'sesion',
]);

function extractKeywords(text: string): string[] {
  return Array.from(
    new Set(
      normalize(text)
        .split(' ')
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
}

function mapToCanonicalCycle(ciclo: string = '', etapa: string = '', curso: string = ''): string {
  const combined = normalize(`${ciclo} ${etapa} ${curso}`);
  if (/bachiller/.test(combined)) return 'Bachillerato';
  if (/eso|secundaria/.test(combined)) return 'ESO';
  if (/tercer|3o|3er|5o|6o/.test(combined)) return 'Tercer Ciclo';
  if (/segundo|2o|3o|4o/.test(combined)) return 'Segundo Ciclo';
  return 'Primer Ciclo';
}

function extractTargetBlocks(saberesSeleccionados: string[] = []): Set<string> {
  const blocks = new Set<string>();
  for (const s of saberesSeleccionados) {
    const match = String(s || '').match(/\b([A-F])\./i) || String(s || '').match(/bloque\s*([A-F])/i);
    if (match) blocks.add(match[1].toUpperCase());
  }
  return blocks;
}

function scoreGame(
  game: JuegoBancoPropio,
  targetCycle: string,
  targetBlocks: Set<string>,
  keywords: string[]
): number {
  let score = 0;

  // Coincidencia de ciclo
  if (game.ciclos.includes(targetCycle)) {
    score += 30;
  } else if (
    (targetCycle === 'Segundo Ciclo' && (game.ciclos.includes('Primer Ciclo') || game.ciclos.includes('Tercer Ciclo'))) ||
    (targetCycle === 'Tercer Ciclo' && game.ciclos.includes('Segundo Ciclo')) ||
    (targetCycle === 'Primer Ciclo' && game.ciclos.includes('Segundo Ciclo')) ||
    (targetCycle === 'ESO' && (game.ciclos.includes('Tercer Ciclo') || game.alternativo))
  ) {
    score += 12;
  }

  // Coincidencia de bloque curricular LOMLOE
  if (targetBlocks.size > 0 && targetBlocks.has(game.bloqueLOMLOE)) {
    score += 22;
  }

  // Coincidencia semántica con temática y saberes
  if (keywords.length > 0) {
    const gameText = normalize(`${game.nombre} ${game.tags.join(' ')} ${game.descripcion}`);
    const gameTagsNorm = normalize(game.tags.join(' '));
    for (const kw of keywords) {
      if (gameTagsNorm.includes(kw)) score += 16;
      else if (gameText.includes(kw)) score += 8;
    }
  }

  // Bonus por riqueza de ficha (tiene reglas, variantes o DUA)
  if (game.descripcion.length >= 90) score += 6;
  if (game.dua) score += 4;
  if (game.reglas) score += 4;
  if (game.variantes) score += 4;
  if (game.alternativo) score += 2;

  return score;
}

export interface BancoSelectionParams {
  ciclo?: string;
  etapa?: string;
  curso?: string;
  tematica?: string;
  saberesSeleccionados?: string[];
  blacklist?: string[];
  numSesiones?: number;
}

export interface BancoSelectionResult {
  calentamientos: JuegoBancoPropio[];
  principales: JuegoBancoPropio[];
  vueltasCalma: JuegoBancoPropio[];
  totalSelected: number;
  allCandidateNamesNormalized: Set<string>;
}

/**
 * Selecciona localmente (0 € coste, <10 ms) el mejor subconjunto de juegos del
 * Banco Propio Crea-Ef ordenado por dificultad ascendente para enviárselo a Gemini.
 */
export function selectRelevantBancoGames({
  ciclo = '',
  etapa = '',
  curso = '',
  tematica = '',
  saberesSeleccionados = [],
  blacklist = [],
  numSesiones = 6,
}: BancoSelectionParams): BancoSelectionResult {
  const targetCycle = mapToCanonicalCycle(ciclo, etapa, curso);
  const targetBlocks = extractTargetBlocks(saberesSeleccionados);
  const keywords = extractKeywords(`${tematica} ${saberesSeleccionados.join(' ')}`);
  const blacklisted = new Set(blacklist.map((b) => normalize(b)).filter(Boolean));

  const scored = BANCO_JUEGOS_PROPIO
    .filter((g) => !blacklisted.has(normalize(g.nombre)))
    .map((g) => ({
      game: g,
      score: scoreGame(g, targetCycle, targetBlocks, keywords),
    }))
    .sort((a, b) => b.score - a.score);

  const warmupsNeeded = Math.min(12, Math.max(6, numSesiones + 2));
  const mainsNeeded = Math.min(36, Math.max(16, numSesiones * 5));
  const coolsNeeded = Math.min(12, Math.max(6, numSesiones + 2));

  const calentamientos = scored
    .filter((x) => x.game.faseIdeal === 'Calentamiento')
    .slice(0, warmupsNeeded)
    .map((x) => x.game);

  const vueltasCalma = scored
    .filter((x) => x.game.faseIdeal === 'Vuelta a la Calma')
    .slice(0, coolsNeeded)
    .map((x) => x.game);

  // Principales: tomar mejores candidatos y ordenarlos de menor a mayor dificultad (1 -> 5)
  const principalesRaw = scored
    .filter((x) => x.game.faseIdeal === 'Principal')
    .slice(0, mainsNeeded)
    .map((x) => x.game);

  const principales = [...principalesRaw].sort((a, b) => a.nivelDificultad - b.nivelDificultad);

  const allCandidateNamesNormalized = new Set<string>(
    [...calentamientos, ...principales, ...vueltasCalma].map((g) => normalize(g.nombre))
  );

  return {
    calentamientos,
    principales,
    vueltasCalma,
    totalSelected: calentamientos.length + principales.length + vueltasCalma.length,
    allCandidateNamesNormalized,
  };
}

/**
 * Formatea un subconjunto del banco en texto ultra-compacto para consumir
 * el mínimo número de tokens en el prompt de Gemini.
 */
export function formatBancoGamesForPrompt(selection: BancoSelectionResult): string {
  const formatLine = (g: JuegoBancoPropio) => {
    const mats = g.materiales.length > 0 ? g.materiales.join(', ') : 'Sin material';
    const shortDesc = g.descripcion.length > 170 ? `${g.descripcion.slice(0, 167)}...` : g.descripcion;
    const tagStr = g.tags.slice(0, 3).join('/');
    return `- [N${g.nivelDificultad}|B${g.bloqueLOMLOE}${tagStr ? `|${tagStr}` : ''}] ${g.nombre}: ${shortDesc} (Mat: ${mats})`;
  };

  return `
CALENTAMIENTO (elegir 1 distinto por sesión):
${selection.calentamientos.map(formatLine).join('\n')}

PARTE PRINCIPAL (ordenados de dificultad N1 a N5; usar progresión ascendente):
${selection.principales.map(formatLine).join('\n')}

VUELTA A LA CALMA (elegir 1 distinto por sesión):
${selection.vueltasCalma.map(formatLine).join('\n')}`.trim();
}

/**
 * Devuelve un juego alternativo del Banco Propio Crea-Ef al instante (0 llamadas a IA)
 * para sustituir una actividad en el Paso 5.
 */
export function pickAlternativeGameFromBanco(params: {
  faseLabel?: string;
  ciclo?: string;
  etapa?: string;
  curso?: string;
  tematica?: string;
  saberesSeleccionados?: string[];
  excludeNames?: string[];
  targetDifficulty?: number;
}): JuegoBancoPropio | null {
  const {
    faseLabel = '',
    ciclo = '',
    etapa = '',
    curso = '',
    tematica = '',
    saberesSeleccionados = [],
    excludeNames = [],
    targetDifficulty,
  } = params;

  const targetCycle = mapToCanonicalCycle(ciclo, etapa, curso);
  const targetBlocks = extractTargetBlocks(saberesSeleccionados);
  const keywords = extractKeywords(`${tematica} ${saberesSeleccionados.join(' ')}`);
  const excluded = new Set(excludeNames.map((n) => normalize(n)).filter(Boolean));

  let targetPhase: 'Calentamiento' | 'Principal' | 'Vuelta a la Calma' = 'Principal';
  if (/calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(faseLabel)) targetPhase = 'Calentamiento';
  else if (/vuelta|calma|reflexi[oó]n|higiene|final/i.test(faseLabel)) targetPhase = 'Vuelta a la Calma';

  const pool = BANCO_JUEGOS_PROPIO.filter(
    (g) => g.faseIdeal === targetPhase && !excluded.has(normalize(g.nombre))
  );

  if (pool.length === 0) return null;

  const ranked = pool
    .map((g) => {
      let s = scoreGame(g, targetCycle, targetBlocks, keywords);
      if (targetDifficulty !== undefined) {
        s += Math.max(0, 12 - Math.abs(g.nivelDificultad - targetDifficulty) * 4);
      }
      return { game: g, score: s };
    })
    .sort((a, b) => b.score - a.score);

  // Elegir aleatoriamente entre el top 10 para que cada clic ofrezca una alternativa variada
  const topSlice = ranked.slice(0, Math.min(10, ranked.length));
  return topSlice[Math.floor(Math.random() * topSlice.length)].game;
}

/**
 * Convierte una ficha del Banco Propio al formato de 5 apartados usado por Step5Sessions y los PDF/Word.
 */
export function formatBancoGameToDescription(g: JuegoBancoPropio): string {
  const terreno = g.lugar || (g.sinMaterial ? 'Pista polideportiva o patio amplio (15x15m) sin necesidad de material.' : 'Pista polideportiva delimitada con conos según el grupo.');
  const roles = g.organizacion || 'Grupos o parejas activas participando simultáneamente con roles rotativos.';
  const desarrollo = g.descripcion || `Dinámica motriz centrada en ${g.tags.slice(0, 2).join(' y ') || 'Educación Física'}.`;
  const normas = g.reglas || '- Respetar el espacio personal y las normas de seguridad.\n- Fomentar la participación activa y el juego limpio.';
  const variaciones = g.variantes || '- Ajustar el espacio de juego o añadir una consigna cooperativa para incrementar el reto.';

  return `Terreno de juego:\n${terreno}\n\nRoles:\n${roles}\n\nDesarrollo del juego:\n${desarrollo}\n\nNormas:\n${normas}\n\nVariaciones:\n${variaciones}`;
}

export function isGameInBancoList(gameName: string, candidateNamesNormalized: Set<string>): boolean {
  const n = normalize(gameName);
  if (!n || n.length < 3) return false;
  if (candidateNamesNormalized.has(n)) return true;
  for (const cand of candidateNamesNormalized) {
    if (cand.length >= 4 && (n.includes(cand) || cand.includes(n))) {
      return true;
    }
  }
  return false;
}
