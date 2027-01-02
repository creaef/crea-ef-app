import fs from 'fs';
import path from 'path';
import XLSX from 'xlsx';

const INPUT_DIR = path.join(process.cwd(), 'banco_entrada');
const OUTPUT_FILE = path.join(process.cwd(), 'src', 'data', 'bancoJuegosPropio.json');

function normalizeKey(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(str) {
  return String(str || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function neutralizeRegionalDecree(str) {
  return cleanText(str)
    .replace(/\(?\s*Orden\s+30\s+de?\s+mayo\s+(?:de\s+)?2023\s*\)?/gi, '')
    .replace(/\(?\s*Decreto\s+10[0-3]\/2023[^)]*\)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

function parsePhase(rawPhase, sourceFile) {
  const txt = normalizeKey(rawPhase);
  let sessionHint = null;
  const sMatch = String(rawPhase || '').match(/\bS\s*(\d+)\b/i);
  if (sMatch) {
    sessionHint = parseInt(sMatch[1], 10);
  }

  let phase = 'Principal';
  if (/calentamiento|activacion|animacion|inicio|inicial|iniciacion/.test(txt) && !/principal/.test(txt)) {
    phase = 'Calentamiento';
  } else if (/vuelta a la calma|calma|relajacion|reflexion|final|higiene/.test(txt) && !/principal/.test(txt)) {
    phase = 'Vuelta a la Calma';
  } else if (/principal|practica|desarrollo|competicion|reto|estacion/.test(txt)) {
    phase = 'Principal';
  } else if (sourceFile.includes('CALENTAMIENTO')) {
    phase = /calma|relaj/i.test(txt) ? 'Vuelta a la Calma' : 'Calentamiento';
  }
  return { phase, sessionHint };
}

function parseCycles(rawCycle, sourceFile) {
  const txt = normalizeKey(rawCycle);
  const found = new Set();

  if (sourceFile.includes('Primer_Ciclo')) found.add('Primer Ciclo');
  if (sourceFile.includes('Segundo_Ciclo')) found.add('Segundo Ciclo');
  if (sourceFile.includes('Tercer_Ciclo')) found.add('Tercer Ciclo');

  if (/todos/.test(txt)) {
    found.add('Primer Ciclo');
    found.add('Segundo Ciclo');
    found.add('Tercer Ciclo');
  }
  if (/1\s*o?\s*ciclo|1er\s*ciclo|primer\s*ciclo|1\s*a\s*4|1\s*y\s*2/.test(txt)) found.add('Primer Ciclo');
  if (/2\s*o?\s*ciclo|2\s*ciclo|segundo\s*ciclo|1\s*a\s*4|3\s*a\s*6|3\s*y\s*4/.test(txt)) found.add('Segundo Ciclo');
  if (/3\s*o?\s*ciclo|3er\s*ciclo|tercer\s*ciclo|3\s*a\s*6|5\s*y\s*6/.test(txt)) found.add('Tercer Ciclo');
  if (/secundaria|eso/.test(txt)) found.add('ESO');
  if (/bachillerato/.test(txt)) found.add('Bachillerato');

  if (found.size === 0) {
    found.add('Primer Ciclo');
    found.add('Segundo Ciclo');
    found.add('Tercer Ciclo');
  }
  return Array.from(found);
}

function parseTags(rawTheme, sourceFile, rawName, rawDesc) {
  const tags = new Set();
  const isPopularFile = /popular/i.test(sourceFile);
  if (isPopularFile) tags.add('Juegos populares');
  if (rawTheme) {
    String(rawTheme)
      .split(/[/,;|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && s.length <= 45)
      .forEach((t) => tags.add(t));
  }
  const combined = normalizeKey(`${rawTheme} ${rawName} ${rawDesc}`);
  if (sourceFile.includes('SIN MATERIAL')) tags.add('Sin material');
  if (sourceFile.includes('ALTERNATIVOS')) tags.add('Deportes alternativos');
  if (/relevo/.test(combined)) tags.add('Relevos');
  if (/atletismo|carrera|salto|valla|velocidad|resistencia/.test(combined)) tags.add('Atletismo');
  if (/cooperat|equipo|grupo/.test(combined)) tags.add('Cooperación');
  if (/expresi|danza|ritmo|mimo|teatro|canci|musica|baile/.test(combined)) tags.add('Expresión corporal');
  if (/equilibrio|postura|higiene|yoga|relax|respiraci|masaje/.test(combined)) tags.add('Salud y postura');
  if (/acrosport|gimnas|voltereta|piramide/.test(combined)) tags.add('Habilidades gimnásticas');
  if (/lanzamiento|punteria|precision|diana|recepci/.test(combined)) tags.add('Lanzamientos y recepciones');
  if (/invasion|porteria|pase|desmarque|balonmano|baloncesto|futbol|datchball|tchoukball|ultimate|kinball|floorball|hockey/.test(combined)) tags.add('Invasión y táctica');
  if (/red|muro|raqueta|badminton|volei|padel|pickleball|ping|tenis|pala/.test(combined)) tags.add('Red y muro');
  if (/beisbol|bate|campo|softbol|golpeo/.test(combined)) tags.add('Bate y campo');
  if (/popular|tradicional|chapa|comba|panuelo|rayuela|cuerda/.test(combined)) tags.add('Juegos populares');
  if (/orientaci|naturaleza|senderismo|pista/.test(combined)) tags.add('Medio natural');
  if (/persecuci|pilla|pillado|cazador|escapar/.test(combined)) tags.add('Persecución');

  return Array.from(tags).slice(0, 8);
}

/**
 * Asigna bloque curricular LOMLOE (A–F) neutro y válido para todas las CCAA.
 * A: Vida activa y saludable
 * B: Organización y gestión de la actividad física
 * C: Resolución de problemas en situaciones motrices
 * D: Autorregulación emocional e interacción social
 * E: Manifestaciones de la cultura motriz
 * F: Interacción eficiente y sostenible con el entorno
 */
function inferBloqueLOMLOE(tags, name, desc, phase, sourceFile = '') {
  if (/popular/i.test(sourceFile)) return 'E';
  const txt = normalizeKey(`${tags.join(' ')} ${name} ${desc}`);
  if (/naturaleza|orientaci|senderismo|entorno|parque|aire libre|sostenib/.test(txt)) return 'F';
  if (/expresi|danza|ritmo|mimo|teatro|canci|musica|baile|popular|tradicional|chapa|rayuela|comba|alternativ/.test(txt)) return 'E';
  if (/cooperat|fair play|empatia|conflicto|inclusion|adaptad|confianza|respeto|igualdad|rol/.test(txt)) return 'D';
  if (phase === 'Vuelta a la Calma' || /salud|higiene|postura|yoga|relax|respiraci|estiramiento|condicion|resistencia|velocidad|fuerza|flexibilidad|calentamiento|milla/.test(txt)) {
    return /invasion|lanzamiento|precision|equipo|oposicion|beisbol/.test(txt) ? 'C' : 'A';
  }
  if (/material|organiza|regla|espacio|arbitr|seguridad/.test(txt) && !/oposicion|invasion|lanzamiento/.test(txt)) return 'B';
  return 'C';
}

function inferDifficulty({ phase, ciclos, sessionHint, desc, name, tags }) {
  if (phase === 'Calentamiento' || phase === 'Vuelta a la Calma') return 1;

  let score = 2;
  if (ciclos.includes('ESO') || ciclos.includes('Bachillerato')) score = 4;
  else if (ciclos.includes('Tercer Ciclo') && !ciclos.includes('Primer Ciclo')) score = 3;
  else if (ciclos.includes('Primer Ciclo') && ciclos.length === 1) score = 2;

  if (sessionHint !== null) {
    if (sessionHint <= 1) score = Math.min(score, 2);
    else if (sessionHint <= 3) score = Math.max(2, Math.min(3, score));
    else if (sessionHint >= 5) score = Math.max(score, 4);
  }

  const txt = normalizeKey(`${name} ${desc} ${tags.join(' ')}`);
  if (/torneo|competicion|partido|tactica|estrategia|oposicion|defensor|intercepci|complej|acrosport|piramide|voleibol|beisbol|ultimate|tchoukball|kinball|datchball/.test(txt)) {
    score = Math.min(5, score + 1);
  } else if (/simplic|basic|imitar|espejo|estatua|libre|reconocimiento|conocer/.test(txt)) {
    score = Math.max(1, score - 1);
  }

  return Math.max(1, Math.min(5, score));
}

function parseMaterials(rawMat) {
  const txt = cleanText(rawMat);
  if (!txt || /^ningun|^sin material|^no necesita|^nada$/i.test(normalizeKey(txt))) return [];
  return Array.from(
    new Set(
      txt
        .split(/[,;\n/]+/)
        .map((m) => m.trim().replace(/\.$/, ''))
        .filter((m) => m.length >= 2 && m.length <= 45)
    )
  ).slice(0, 8);
}

function run() {
  if (!fs.existsSync(INPUT_DIR)) {
    console.error('No se encontró la carpeta banco_entrada/');
    process.exit(1);
  }

  const files = fs.readdirSync(INPUT_DIR).filter((f) => f.endsWith('.xlsx'));
  const merged = new Map();
  let rawCount = 0;

  for (const file of files) {
    const wb = XLSX.readFile(path.join(INPUT_DIR, file));
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
    if (rows.length === 0) continue;

    const cols = Object.keys(rows[0]);
    const nameCol = cols.find((c) => /^(nombre|nombre del juego|nombre de la actividad)/i.test(c.trim())) || cols[1];
    const descCol = cols.find((c) => /descripci[oó]n|desarrollo/i.test(c));
    const orgCol = cols.find((c) => /organizaci[oó]n/i.test(c));
    const placeCol = cols.find((c) => /lugar/i.test(c));
    const ruleCol = cols.find((c) => /regla/i.test(c));
    const varCol = cols.find((c) => /variante/i.test(c));
    const obsCol = cols.find((c) => /observacion/i.test(c));
    const themeCol = cols.find((c) => /tem[aá]tica|contenido/i.test(c));
    const phaseCol = cols.find((c) => /fase/i.test(c));
    const cycleCol = cols.find((c) => /ciclo|nivel/i.test(c));
    const duaCol = cols.find((c) => /diversidad/i.test(c));
    const matCol = cols.find((c) => /material/i.test(c));

    for (const r of rows) {
      rawCount++;
      const nombre = cleanText(r[nameCol]);
      if (!nombre || nombre.length < 2) continue;

      const key = normalizeKey(nombre);
      if (!key) continue;

      const descParts = [];
      const rawDesc = descCol ? cleanText(r[descCol]) : '';
      if (rawDesc) descParts.push(rawDesc);

      const lugar = placeCol ? cleanText(r[placeCol]) : '';
      const organizacion = orgCol ? cleanText(r[orgCol]) : '';
      const reglas = ruleCol ? cleanText(r[ruleCol]) : '';
      const variantes = varCol ? cleanText(r[varCol]) : '';
      const obs = obsCol ? cleanText(r[obsCol]) : '';
      const rawTheme = themeCol ? cleanText(r[themeCol]) : '';
      const rawPhase = phaseCol ? cleanText(r[phaseCol]) : '';
      const rawCycle = cycleCol ? cleanText(r[cycleCol]) : '';
      const dua = duaCol ? neutralizeRegionalDecree(r[duaCol]) : '';
      const materiales = matCol ? parseMaterials(r[matCol]) : [];

      const { phase, sessionHint } = parsePhase(rawPhase, file);
      const ciclos = parseCycles(rawCycle, file);
      const tags = parseTags(rawTheme, file, nombre, rawDesc);
      const sinMaterial = file.includes('SIN MATERIAL') || materiales.length === 0;
      const alternativo = file.includes('ALTERNATIVOS');

      const isPopularFile = /popular/i.test(file);
      const candidate = {
        nombre,
        ciclos,
        faseIdeal: phase,
        tags,
        bloqueLOMLOE: inferBloqueLOMLOE(tags, nombre, rawDesc, phase, file),
        nivelDificultad: inferDifficulty({ phase, ciclos, sessionHint, desc: rawDesc, name: nombre, tags }),
        sinMaterial,
        alternativo,
        descripcion: neutralizeRegionalDecree(descParts.join(' ')),
        organizacion: organizacion || undefined,
        lugar: lugar && !/materiale ningur/i.test(lugar) ? lugar : undefined,
        reglas: reglas || undefined,
        variantes: variantes || undefined,
        dua: dua || (obs || undefined),
        materiales,
      };

      if (!merged.has(key)) {
        merged.set(key, candidate);
      } else {
        const prev = merged.get(key);
        // Fusionar ciclos, tags y materiales
        prev.ciclos = Array.from(new Set([...prev.ciclos, ...candidate.ciclos]));
        prev.tags = isPopularFile
          ? Array.from(new Set([...candidate.tags, ...prev.tags])).slice(0, 10)
          : Array.from(new Set([...prev.tags, ...candidate.tags])).slice(0, 10);
        prev.materiales = Array.from(new Set([...prev.materiales, ...candidate.materiales])).slice(0, 8);
        prev.sinMaterial = prev.sinMaterial || candidate.sinMaterial;
        prev.alternativo = prev.alternativo || candidate.alternativo;
        if (isPopularFile) prev.bloqueLOMLOE = 'E';

        // Conservar la descripción más rica
        if (candidate.descripcion.length > prev.descripcion.length) {
          prev.descripcion = candidate.descripcion;
        }
        if (!prev.dua && candidate.dua) prev.dua = candidate.dua;
        if (!prev.reglas && candidate.reglas) prev.reglas = candidate.reglas;
        if (!prev.variantes && candidate.variantes) prev.variantes = candidate.variantes;
        if (!prev.organizacion && candidate.organizacion) prev.organizacion = candidate.organizacion;
        if (!prev.lugar && candidate.lugar) prev.lugar = candidate.lugar;
        if (prev.faseIdeal === 'Principal' && candidate.faseIdeal !== 'Principal' && file.includes('CALENTAMIENTO')) {
          prev.faseIdeal = candidate.faseIdeal;
        }
      }
    }
  }

  // Filtrar juegos completamente vacíos sin descripción ni reglas
  const finalList = Array.from(merged.values())
    .filter((g) => g.nombre && (g.descripcion.length >= 10 || (g.reglas && g.reglas.length >= 10)))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    .map((g, i) => ({
      id: `bp-${String(i + 1).padStart(4, '0')}`,
      ...g,
    }));

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(finalList), 'utf8');

  // Estadísticas
  const byPhase = {};
  const byBlock = {};
  const byCycle = {};
  const byDiff = {};
  let sinMatCount = 0;
  let altCount = 0;

  for (const g of finalList) {
    byPhase[g.faseIdeal] = (byPhase[g.faseIdeal] || 0) + 1;
    byBlock[g.bloqueLOMLOE] = (byBlock[g.bloqueLOMLOE] || 0) + 1;
    byDiff[g.nivelDificultad] = (byDiff[g.nivelDificultad] || 0) + 1;
    if (g.sinMaterial) sinMatCount++;
    if (g.alternativo) altCount++;
    for (const c of g.ciclos) byCycle[c] = (byCycle[c] || 0) + 1;
  }

  const sizeKb = Math.round(fs.statSync(OUTPUT_FILE).size / 1024);
  console.log(`✅ Generado ${OUTPUT_FILE} (${sizeKb} KB)`);
  console.log(`   Filas brutas leídas: ${rawCount}`);
  console.log(`   Juegos únicos limpios: ${finalList.length}`);
  console.log(`   Por fase:`, byPhase);
  console.log(`   Por bloque LOMLOE:`, byBlock);
  console.log(`   Por ciclo (multietiqueta):`, byCycle);
  console.log(`   Por dificultad (1-5):`, byDiff);
  console.log(`   Sin material: ${sinMatCount} | Deportes alternativos: ${altCount}`);
}

run();
