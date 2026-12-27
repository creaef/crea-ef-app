import { CREA_EF_LOGO_URL } from '../components/CreaEfLogo';
import { CREA_EF_LOGO_BASE64 } from './logoBase64';
import { ComunidadAutonoma, EtapaEducativa } from '../types';

interface NormativaComunidad {
  [etapa: string]: string;
}

const NORMATIVAS_POR_COMUNIDAD: Record<string, NormativaComunidad> = {
  'Andalucía': {
    'Infantil': 'Decreto 100/2023 de Psicomotricidad en Andalucía',
    'Primaria': 'Decreto 101/2023 de Educación Física en Andalucía',
    'ESO': 'Decreto 102/2023 de Educación Física en Andalucía',
    'Bachillerato': 'Decreto 103/2023 de Educación Física en Andalucía',
  },
  'Aragón': {
    'Infantil': 'Orden ECD/853/2022 de Aragón',
    'Primaria': 'Orden ECD/1112/2022 de Aragón',
    'ESO': 'Orden ECD/1172/2022 de Aragón',
    'Bachillerato': 'Orden ECD/1173/2022 de Aragón',
  },
  'Asturias': {
    'Infantil': 'Decreto 56/2022 de Asturias',
    'Primaria': 'Decreto 57/2022 de Asturias',
    'ESO': 'Decreto 59/2022 de Asturias',
    'Bachillerato': 'Decreto 60/2022 de Asturias',
  },
  'Cantabria': {
    'Infantil': 'Decreto 66/2022 de Cantabria',
    'Primaria': 'Decreto 66/2022 de Cantabria',
    'ESO': 'Decreto 65/2022 de Cantabria',
    'Bachillerato': 'Decreto 73/2022 de Cantabria',
  },
  'Castilla y León': {
    'Infantil': 'Decreto 36/2022 de Castilla y León',
    'Primaria': 'Decreto 38/2022 de Castilla y León',
    'ESO': 'Decreto 39/2022 de Castilla y León',
    'Bachillerato': 'Decreto 40/2022 de Castilla y León',
  },
  'Castilla-La Mancha': {
    'Infantil': 'Decreto 80/2022 de Castilla-La Mancha',
    'Primaria': 'Decreto 81/2022 de Castilla-La Mancha',
    'ESO': 'Decreto 82/2022 de Castilla-La Mancha',
    'Bachillerato': 'Decreto 83/2022 de Castilla-La Mancha',
  },
  'Catalunya': {
    'Infantil': 'Decret 21/2023 de Catalunya',
    'Primaria': 'Decret 175/2022 de Catalunya',
    'ESO': 'Decret 175/2022 de Catalunya',
    'Bachillerato': 'Decret 171/2022 de Catalunya',
  },
  'Comunidad de Madrid': {
    'Infantil': 'Decreto 36/2022 de la Comunidad de Madrid',
    'Primaria': 'Decreto 61/2022 de la Comunidad de Madrid',
    'ESO': 'Decreto 65/2022 de la Comunidad de Madrid',
    'Bachillerato': 'Decreto 64/2022 de la Comunidad de Madrid',
  },
  'Comunidad Valenciana': {
    'Infantil': 'Decret 100/2022 de la Comunidad Valenciana',
    'Primaria': 'Decret 106/2022 de la Comunidad Valenciana',
    'ESO': 'Decret 107/2022 de la Comunidad Valenciana',
    'Bachillerato': 'Decret 108/2022 de la Comunidad Valenciana',
  },
  'Extremadura': {
    'Infantil': 'Decreto 98/2022 de Extremadura',
    'Primaria': 'Decreto 107/2022 de Extremadura',
    'ESO': 'Decreto 110/2022 de Extremadura',
    'Bachillerato': 'Decreto 109/2022 de Extremadura',
  },
  'Galicia': {
    'Infantil': 'Decreto 150/2022 de Galicia',
    'Primaria': 'Decreto 155/2022 de Galicia',
    'ESO': 'Decreto 156/2022 de Galicia',
    'Bachillerato': 'Decreto 157/2022 de Galicia',
  },
  'La Rioja': {
    'Infantil': 'Decreto 39/2022 de La Rioja',
    'Primaria': 'Decreto 41/2022 de La Rioja',
    'ESO': 'Decreto 42/2022 de La Rioja',
    'Bachillerato': 'Decreto 43/2022 de La Rioja',
  },
  'Navarra': {
    'Infantil': 'Decreto Foral 66/2022 de Navarra',
    'Primaria': 'Decreto Foral 67/2022 de Navarra',
    'ESO': 'Decreto Foral 71/2022 de Navarra',
    'Bachillerato': 'Decreto Foral 72/2022 de Navarra',
  },
  'País Vasco': {
    'Infantil': 'Decreto 75/2023 de Euskadi',
    'Primaria': 'Decreto 77/2023 de Euskadi',
    'ESO': 'Decreto 77/2023 de Euskadi',
    'Bachillerato': 'Decreto 76/2023 de Euskadi',
  },
  'Región de Murcia': {
    'Infantil': 'Decreto 196/2022 de la Región de Murcia',
    'Primaria': 'Decreto 209/2022 de la Región de Murcia',
    'ESO': 'Decreto 235/2022 de la Región de Murcia',
    'Bachillerato': 'Decreto 243/2022 de la Región de Murcia',
  },
};

const NORMATIVA_CORTA_POR_COMUNIDAD: Record<string, NormativaComunidad> = {
  'Andalucía': {
    'Infantil': 'Decreto 100/2023',
    'Primaria': 'Decreto 101/2023',
    'ESO': 'Decreto 102/2023',
    'Bachillerato': 'Decreto 103/2023',
  },
  'Aragón': {
    'Infantil': 'Orden ECD/853/2022',
    'Primaria': 'Orden ECD/1112/2022',
    'ESO': 'Orden ECD/1172/2022',
    'Bachillerato': 'Orden ECD/1173/2022',
  },
  'Asturias': {
    'Infantil': 'Decreto 56/2022',
    'Primaria': 'Decreto 57/2022',
    'ESO': 'Decreto 59/2022',
    'Bachillerato': 'Decreto 60/2022',
  },
  'Cantabria': {
    'Infantil': 'Decreto 66/2022',
    'Primaria': 'Decreto 66/2022',
    'ESO': 'Decreto 65/2022',
    'Bachillerato': 'Decreto 73/2022',
  },
  'Castilla y León': {
    'Infantil': 'Decreto 36/2022',
    'Primaria': 'Decreto 38/2022',
    'ESO': 'Decreto 39/2022',
    'Bachillerato': 'Decreto 40/2022',
  },
  'Castilla-La Mancha': {
    'Infantil': 'Decreto 80/2022',
    'Primaria': 'Decreto 81/2022',
    'ESO': 'Decreto 82/2022',
    'Bachillerato': 'Decreto 83/2022',
  },
  'Catalunya': {
    'Infantil': 'Decret 21/2023',
    'Primaria': 'Decret 175/2022',
    'ESO': 'Decret 175/2022',
    'Bachillerato': 'Decret 171/2022',
  },
  'Comunidad de Madrid': {
    'Infantil': 'Decreto 36/2022',
    'Primaria': 'Decreto 61/2022',
    'ESO': 'Decreto 65/2022',
    'Bachillerato': 'Decreto 64/2022',
  },
  'Comunidad Valenciana': {
    'Infantil': 'Decret 100/2022',
    'Primaria': 'Decret 106/2022',
    'ESO': 'Decret 107/2022',
    'Bachillerato': 'Decret 108/2022',
  },
  'Extremadura': {
    'Infantil': 'Decreto 98/2022',
    'Primaria': 'Decreto 107/2022',
    'ESO': 'Decreto 110/2022',
    'Bachillerato': 'Decreto 109/2022',
  },
  'Galicia': {
    'Infantil': 'Decreto 150/2022',
    'Primaria': 'Decreto 155/2022',
    'ESO': 'Decreto 156/2022',
    'Bachillerato': 'Decreto 157/2022',
  },
  'La Rioja': {
    'Infantil': 'Decreto 39/2022',
    'Primaria': 'Decreto 41/2022',
    'ESO': 'Decreto 42/2022',
    'Bachillerato': 'Decreto 43/2022',
  },
  'Navarra': {
    'Infantil': 'Decreto Foral 66/2022',
    'Primaria': 'Decreto Foral 67/2022',
    'ESO': 'Decreto Foral 71/2022',
    'Bachillerato': 'Decreto Foral 72/2022',
  },
  'País Vasco': {
    'Infantil': 'Decreto 75/2023',
    'Primaria': 'Decreto 77/2023',
    'ESO': 'Decreto 77/2023',
    'Bachillerato': 'Decreto 76/2023',
  },
  'Región de Murcia': {
    'Infantil': 'Decreto 196/2022',
    'Primaria': 'Decreto 209/2022',
    'ESO': 'Decreto 235/2022',
    'Bachillerato': 'Decreto 243/2022',
  },
};

export const BANDERAS_COMUNIDAD: Record<string, string> = {
  'Andalucía': '/flags/andalucia.png',
  'Aragón': '/flags/aragon.png',
  'Asturias': '/flags/asturias.png',
  'Cantabria': '/flags/cantabria.png',
  'Castilla y León': '/flags/castilla_y_leon.png',
  'Castilla-La Mancha': '/flags/castilla_la_mancha.png',
  'Catalunya': '/flags/catalunya.png',
  'Comunidad de Madrid': '/flags/madrid.png',
  'Comunidad Valenciana': '/flags/valencia.png',
  'Extremadura': '/flags/extremadura.png',
  'Galicia': '/flags/galicia.png',
  'La Rioja': '/flags/la_rioja.png',
  'Navarra': '/flags/navarra.png',
  'País Vasco': '/flags/pais_vasco.png',
  'Región de Murcia': '/flags/murcia.png',
};

export function getNormativaForEtapa(etapa: EtapaEducativa, comunidad: ComunidadAutonoma = 'Andalucía'): string {
  const normativas = NORMATIVAS_POR_COMUNIDAD[comunidad] || NORMATIVAS_POR_COMUNIDAD['Andalucía'];
  return normativas[etapa] || normativas['Primaria'];
}

export function getNormativaCortaForEtapa(etapa: EtapaEducativa, comunidad: ComunidadAutonoma = 'Andalucía'): string {
  const normativas = NORMATIVA_CORTA_POR_COMUNIDAD[comunidad] || NORMATIVA_CORTA_POR_COMUNIDAD['Andalucía'];
  return normativas[etapa] || normativas['Primaria'];
}

export function getBanderaComunidad(comunidad: ComunidadAutonoma): string {
  return BANDERAS_COMUNIDAD[comunidad] || '/flags/andalucia.png';
}

export const OFFICIAL_LOGO_SRC = CREA_EF_LOGO_BASE64;

export const OFFICIAL_LOGO_IMG_HTML = `
  <img src="${OFFICIAL_LOGO_SRC}" alt="Logo Crea-Ef" style="height: 44px; width: auto; max-width: 48px; object-fit: contain; border-radius: 6px; display: block;" />
`;

/**
 * Genera el encabezado oficial de página con el logotipo de Crea-Ef,
 * nombre de la aplicación, lema oficial LOMLOE y membrete de registro.
 */
export function renderOfficialDocumentHeaderHtml(
  docTitle: string = 'DOCUMENTO OFICIAL PROGRAMACIÓN',
  regId: string = 'SDA-EF-2026',
  etapa: EtapaEducativa = 'Primaria',
  comunidad: ComunidadAutonoma = 'Andalucía'
): string {
  const dateStr = new Date().toLocaleDateString('es-ES');
  return `
    <table style="width: 100%; border-bottom: 2.5px solid #007A33; margin-bottom: 18px; font-family: Arial, sans-serif; border-collapse: collapse; page-break-after: avoid; break-after: avoid;">
      <tr>
        <td style="width: 44px; vertical-align: middle; padding-right: 10px; padding-bottom: 12px; border: none;">
          ${OFFICIAL_LOGO_IMG_HTML}
        </td>
        <td style="vertical-align: middle; text-align: left; padding-bottom: 12px; border: none;">
          <h1 style="margin: 0; font-size: 15px; font-weight: 900; color: #0A2240; font-family: Arial, sans-serif; line-height: 1.1;">
            <span style="color: #E85D04;">Crea-</span><span style="color: #0284C7;">Ef</span>
          </h1>
          <p style="margin: 1px 0 0 0; font-size: 9.5px; font-weight: bold; color: #334155; line-height: 1.2;">
            Diseña y personaliza tus Situaciones de Aprendizaje de EF
          </p>
          <p style="margin: 1px 0 0 0; font-size: 8.5px; color: #007A33; font-weight: 600; line-height: 1.2;">
            Programación Oficial LOMLOE • ${getNormativaForEtapa(etapa, comunidad)}
          </p>
        </td>
        <td style="text-align: right; vertical-align: middle; padding-bottom: 12px; font-size: 8.5px; color: #64748b; line-height: 1.3; border: none; white-space: nowrap;">
          <div style="font-weight: bold; color: #0A2240; font-size: 9px;">${docTitle}</div>
          <div>Fecha: ${dateStr}</div>
          <div>ID Registro: ${regId}</div>
        </td>
      </tr>
    </table>
  `;
}

