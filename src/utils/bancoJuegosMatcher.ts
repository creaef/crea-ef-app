import bancoRaw from '../data/bancoJuegosPropio.json';

export type FaseBanco = 'Calentamiento' | 'Principal' | 'Vuelta a la Calma';

export interface JuegoBancoPropio {
  id: string;
  nombre: string;
  ciclos: string[];
  faseIdeal: FaseBanco;
  fases?: FaseBanco[];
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

const DOMAIN_STEM_RULES: Array<[RegExp, string]> = [
  [/^cooper/, 'cooper'],
  [/^colabor/, 'colabor'],
  [/^tradicion/, 'tradicion'],
  [/^popular/, 'popular'],
  [/^piramid/, 'piramid'],
  [/^acrosp/, 'acrosport'],
  [/^lanz(?:am|ad|ar|a|o)?/, 'lanz'],
  [/^(?:recepc|recib)/, 'recepc'],
  [/^desplaz/, 'desplaz'],
  [/^expres/, 'expres'],
  [/^alternativ/, 'alternativ'],
  [/^atlet/, 'atlet'],
  [/^equilibr/, 'equilibr'],
  [/^coordin/, 'coordin'],
  [/^(?:persec|persig)/, 'persec'],
  [/^orient/, 'orient'],
  [/^inclu/, 'inclu'],
  [/^confi/, 'confi'],
  [/^respet/, 'respet'],
  [/^relaj/, 'relaj'],
  [/^respir/, 'respir'],
  [/^calent/, 'calent'],
  [/^gimnas/, 'gimnas'],
  [/^volter/, 'volter'],
  [/^golpe/, 'golpe'],
  [/^conduc/, 'conduc'],
  [/^precis/, 'precis'],
  [/^relev/, 'relev'],
  [/^(?:velocidad|veloz)/, 'veloz'],
  [/^resist/, 'resist'],
  [/^flexib/, 'flexib'],
  [/^movil/, 'movil'],
  [/^ritm/, 'ritm'],
  [/^music/, 'music'],
  [/^danz/, 'danz'],
  [/^bail/, 'bail'],
  [/^comunic/, 'comunic'],
  [/^empat/, 'empat'],
  [/^solidar/, 'solidar'],
  [/^salud/, 'salud'],
  [/^postur/, 'postur'],
  [/^natural/, 'natural'],
  [/^salt/, 'salt'],
  [/^carrer/, 'carrer'],
  [/^punter/, 'punter'],
  [/^transport/, 'transport'],
  [/^paracaid/, 'paracaid'],
  [/^cuerd/, 'cuerd'],
  [/^comb/, 'comba'],
];

function stemEs(word: string): string {
  if (word.length <= 3) return word;
  for (const [re, root] of DOMAIN_STEM_RULES) {
    if (re.test(word)) return root;
  }
  let w = word;
  if (w.length >= 6 && /(?:iones|acion|icion)$/.test(w)) {
    w = w.replace(/(?:iones|acion|icion)$/, '');
  } else if (w.length >= 6 && /es$/.test(w) && !/[aeiou]es$/.test(w)) {
    w = w.slice(0, -2);
  } else if (w.length >= 5 && w.endsWith('s')) {
    w = w.slice(0, -1);
  }
  if (w.length >= 6 && (w.endsWith('o') || w.endsWith('a'))) {
    w = w.slice(0, -1);
  }
  return w;
}

function tokenize(normStr: string): string[] {
  if (!normStr) return [];
  return normStr.split(' ').filter((w) => w.length >= 2);
}

interface IndexedJuego {
  game: JuegoBancoPropio;
  nombreNorm: string;
  nombreTokens: Set<string>;
  nombreStems: Set<string>;
  tagsTokens: Set<string>;
  tagsStems: Set<string>;
  descTokens: Set<string>;
  descStems: Set<string>;
  fasesSet: Set<FaseBanco>;
  qualityBonus: number;
}

// Pre-indexación única al cargar el módulo (O(1) en búsquedas, <1 ms total)
const INDEXED_BANCO: IndexedJuego[] = BANCO_JUEGOS_PROPIO.map((game) => {
  const nombreNorm = normalize(game.nombre);
  const nombreArr = tokenize(nombreNorm);
  const tagsArr = tokenize(normalize(game.tags.join(' ')));
  const descArr = tokenize(normalize(game.descripcion));

  const fasesSet = new Set<FaseBanco>([game.faseIdeal]);
  if (Array.isArray(game.fases)) {
    for (const f of game.fases) fasesSet.add(f);
  }

  let qualityBonus = 0;
  if (game.descripcion.length >= 90) qualityBonus += 6;
  if (game.dua) qualityBonus += 4;
  if (game.reglas) qualityBonus += 4;
  if (game.variantes) qualityBonus += 4;
  if (game.alternativo) qualityBonus += 2;

  return {
    game,
    nombreNorm,
    nombreTokens: new Set(nombreArr),
    nombreStems: new Set(nombreArr.map(stemEs)),
    tagsTokens: new Set(tagsArr),
    tagsStems: new Set(tagsArr.map(stemEs)),
    descTokens: new Set(descArr),
    descStems: new Set(descArr.map(stemEs)),
    fasesSet,
    qualityBonus,
  };
});

const STOPWORDS = new Set([
  'de', 'la', 'el', 'los', 'las', 'en', 'con', 'para', 'por', 'del', 'una', 'uno', 'unos', 'unas',
  'que', 'como', 'sobre', 'entre', 'mas', 'sus', 'sin', 'al', 'lo', 'se', 'ef', 'educacion', 'fisica',
  'juegos', 'juego', 'actividad', 'actividades', 'primaria', 'ciclo', 'curso', 'sda', 'sesion',
  'deporte', 'deportes', 'habilidad', 'habilidades', 'motriz', 'motrices', 'basica', 'basicas',
  'unidad', 'didactica', 'situacion', 'aprendizaje', 'trabajo',
]);

interface KeywordEntry {
  word: string;
  stem: string;
  isShort: boolean;
}

function extractKeywords(text: string): KeywordEntry[] {
  const words = Array.from(
    new Set(
      normalize(text)
        .split(' ')
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
  return words.map((word) => ({
    word,
    stem: stemEs(word),
    isShort: word.length <= 4,
  }));
}

function mapToCanonicalCycle(ciclo: string = '', etapa: string = '', curso: string = ''): string {
  const combined = normalize(`${ciclo} ${etapa} ${curso}`);
  if (/bachiller/.test(combined)) return 'Bachillerato';
  if (/\beso\b|secundaria/.test(combined)) return 'ESO';
  if (/tercer|3er|\b5o?\s*primaria|\b6o?\s*primaria|\b5o\b|\b6o\b/.test(combined)) return 'Tercer Ciclo';
  if (/segundo|2o\s*ciclo|\b3o?\s*primaria|\b4o?\s*primaria|\b3o\b|\b4o\b/.test(combined)) return 'Segundo Ciclo';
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

function scoreIndexedGame(
  item: IndexedJuego,
  targetCycle: string,
  targetBlocks: Set<string>,
  keywords: KeywordEntry[]
): number {
  const { game } = item;
  let score = 0;

  // Coincidencia de ciclo
  if (game.ciclos.includes(targetCycle)) {
    score += 28;
  } else if (
    (targetCycle === 'Segundo Ciclo' && (game.ciclos.includes('Primer Ciclo') || game.ciclos.includes('Tercer Ciclo'))) ||
    (targetCycle === 'Tercer Ciclo' && game.ciclos.includes('Segundo Ciclo')) ||
    (targetCycle === 'Primer Ciclo' && game.ciclos.includes('Segundo Ciclo')) ||
    (targetCycle === 'ESO' && (game.ciclos.includes('Tercer Ciclo') || game.alternativo))
  ) {
    score += 10;
  }

  // Coincidencia de bloque curricular LOMLOE
  if (targetBlocks.size > 0 && targetBlocks.has(game.bloqueLOMLOE)) {
    score += 20;
  }

  // Coincidencia temática precisa (palabra exacta > raíz en español; sin falsos positivos en palabras cortas)
  if (keywords.length > 0) {
    let matchedCount = 0;
    for (const kw of keywords) {
      let kwScore = 0;
      if (item.nombreTokens.has(kw.word)) kwScore = 24;
      else if (!kw.isShort && item.nombreStems.has(kw.stem)) kwScore = 18;
      else if (item.tagsTokens.has(kw.word)) kwScore = 20;
      else if (!kw.isShort && item.tagsStems.has(kw.stem)) kwScore = 14;
      else if (item.descTokens.has(kw.word)) kwScore = 10;
      else if (!kw.isShort && item.descStems.has(kw.stem)) kwScore = 6;

      if (kwScore > 0) {
        score += kwScore;
        matchedCount++;
      }
    }
    // Bonus extra cuando un juego acierta varias palabras clave de la temática
    if (matchedCount >= 2) score += (matchedCount - 1) * 8;
  }

  // Bonus por riqueza de ficha (tiene reglas, variantes o DUA)
  score += item.qualityBonus;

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
 * Selecciona localmente (0 € coste, <1 ms) el mejor subconjunto de juegos del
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

  const scored = INDEXED_BANCO
    .filter((item) => !blacklisted.has(item.nombreNorm))
    .map((item) => ({
      item,
      score: scoreIndexedGame(item, targetCycle, targetBlocks, keywords),
    }))
    .sort((a, b) => b.score - a.score);

  const warmupsNeeded = Math.min(12, Math.max(6, numSesiones + 2));
  const mainsNeeded = Math.min(36, Math.max(16, numSesiones * 5));
  const coolsNeeded = Math.min(12, Math.max(6, numSesiones + 2));

  // Evitar repetir el mismo juego de doble fase en dos bloques distintos
  const pickedNames = new Set<string>();

  const calentamientos: JuegoBancoPropio[] = [];
  for (const x of scored) {
    if (calentamientos.length >= warmupsNeeded) break;
    if (x.item.fasesSet.has('Calentamiento') && !pickedNames.has(x.item.nombreNorm)) {
      calentamientos.push(x.item.game);
      pickedNames.add(x.item.nombreNorm);
    }
  }

  const vueltasCalma: JuegoBancoPropio[] = [];
  for (const x of scored) {
    if (vueltasCalma.length >= coolsNeeded) break;
    if (x.item.fasesSet.has('Vuelta a la Calma') && !pickedNames.has(x.item.nombreNorm)) {
      vueltasCalma.push(x.item.game);
      pickedNames.add(x.item.nombreNorm);
    }
  }

  // Principales: tomar mejores candidatos y ordenarlos de menor a mayor dificultad (1 -> 5)
  const principalesRaw: JuegoBancoPropio[] = [];
  for (const x of scored) {
    if (principalesRaw.length >= mainsNeeded) break;
    if (x.item.fasesSet.has('Principal') && !pickedNames.has(x.item.nombreNorm)) {
      principalesRaw.push(x.item.game);
      pickedNames.add(x.item.nombreNorm);
    }
  }

  const principales = [...principalesRaw].sort((a, b) => a.nivelDificultad - b.nivelDificultad);

  return {
    calentamientos,
    principales,
    vueltasCalma,
    totalSelected: calentamientos.length + principales.length + vueltasCalma.length,
    allCandidateNamesNormalized: pickedNames,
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

  let targetPhase: FaseBanco = 'Principal';
  if (/calentamiento|activaci[oó]n|inicial|animaci[oó]n/i.test(faseLabel)) targetPhase = 'Calentamiento';
  else if (/vuelta|calma|reflexi[oó]n|higiene|final/i.test(faseLabel)) targetPhase = 'Vuelta a la Calma';

  const pool = INDEXED_BANCO.filter(
    (item) => item.fasesSet.has(targetPhase) && !excluded.has(item.nombreNorm)
  );

  if (pool.length === 0) return null;

  const ranked = pool
    .map((item) => {
      let s = scoreIndexedGame(item, targetCycle, targetBlocks, keywords);
      if (targetDifficulty !== undefined) {
        s += Math.max(0, 12 - Math.abs(item.game.nivelDificultad - targetDifficulty) * 4);
      }
      return { game: item.game, score: s };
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
