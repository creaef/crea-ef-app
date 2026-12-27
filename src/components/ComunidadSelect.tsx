import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { ComunidadAutonoma, EtapaEducativa } from '../types';
import { getBanderaComunidad, getNormativaCortaForEtapa } from '../utils/documentHeader';

export const COMUNIDADES_AUTONOMAS: ComunidadAutonoma[] = [
  'Andalucía',
  'Aragón',
  'Asturias',
  'Cantabria',
  'Castilla y León',
  'Castilla-La Mancha',
  'Catalunya',
  'Comunidad de Madrid',
  'Comunidad Valenciana',
  'Extremadura',
  'Galicia',
  'La Rioja',
  'Navarra',
  'País Vasco',
  'Región de Murcia',
];

interface ComunidadSelectProps {
  value: ComunidadAutonoma;
  etapa: EtapaEducativa;
  onChange: (comunidad: ComunidadAutonoma) => void;
}

export const ComunidadSelect: React.FC<ComunidadSelectProps> = ({ value, etapa, onChange }) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const selectedFlag = getBanderaComunidad(value);
  const selectedDecreto = getNormativaCortaForEtapa(etapa, value);

  return (
    <div ref={containerRef} className="relative">
      <button
        id="select-sda-comunidad"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`w-full px-2.5 py-1.5 rounded-xl border text-left transition flex items-center justify-between gap-2 bg-slate-50 cursor-pointer ${
          isOpen
            ? 'border-indigo-600 ring-2 ring-indigo-500/20 bg-white'
            : 'border-slate-300 hover:border-indigo-400 hover:bg-white'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <img
            src={selectedFlag}
            alt={`Bandera de ${value}`}
            className="w-6 h-4 object-cover rounded-[3px] border border-slate-300 shadow-2xs shrink-0 bg-white"
          />
          <div className="min-w-0 leading-tight">
            <span className="block text-xs font-bold text-slate-900 truncate">{value}</span>
            <span className="block text-[10px] font-semibold text-indigo-700 truncate">
              {selectedDecreto}
            </span>
          </div>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-200 ${
            isOpen ? 'rotate-180 text-indigo-700' : ''
          }`}
        />
      </button>

      {isOpen && (
        <ul
          role="listbox"
          aria-label="Seleccionar Comunidad Autónoma"
          className="absolute left-0 top-full mt-1.5 z-50 w-[300px] sm:w-[320px] max-h-72 overflow-y-auto bg-white rounded-xl border border-slate-200 shadow-2xl py-1.5 scrollbar-thin"
        >
          {COMUNIDADES_AUTONOMAS.map((com) => {
            const isSelected = com === value;
            const flagSrc = getBanderaComunidad(com);
            const decretoCorto = getNormativaCortaForEtapa(etapa, com);

            return (
              <li key={com} role="option" aria-selected={isSelected}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(com);
                    setIsOpen(false);
                  }}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-2.5 text-left transition cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-50 text-indigo-950'
                      : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <img
                      src={flagSrc}
                      alt={`Bandera de ${com}`}
                      loading="lazy"
                      className="w-6 h-4 object-cover rounded-[3px] border border-slate-300 shadow-2xs shrink-0 bg-white"
                    />
                    <div className="min-w-0 leading-tight">
                      <span className={`block text-xs truncate ${isSelected ? 'font-extrabold text-indigo-950' : 'font-semibold text-slate-800'}`}>
                        {com}
                      </span>
                      <span className={`inline-block text-[10px] font-bold px-1.5 py-0.2 rounded mt-0.5 border ${
                        isSelected
                          ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}>
                        {decretoCorto}
                      </span>
                    </div>
                  </div>
                  {isSelected && <Check className="w-4 h-4 text-indigo-700 shrink-0 stroke-[3]" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
