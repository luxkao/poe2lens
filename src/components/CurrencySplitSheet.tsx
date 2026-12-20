import { ArrowLeftRight, Calculator, X } from 'lucide-react';
import { useState } from 'react';
import type { LeagueEconomyData } from '../types/poe2';
import { BottomSheet } from './BottomSheet';

interface CurrencySplitSheetProps {
  open: boolean;
  onClose: () => void;
  economy: LeagueEconomyData | null;
}

type InputCurrency = 'div' | 'ex' | 'chaos';

export function CurrencySplitSheet({ open, onClose, economy }: CurrencySplitSheetProps) {
  const [unit, setUnit] = useState<InputCurrency>('div');
  const [rawValue, setRawValue] = useState('1.5');

  const divInEx = economy?.rates.divineInExalted ?? 300;
  const divInChaos = economy?.rates.divineInChaos ?? 20;
  const chaosInEx =
    economy && economy.rates.exaltedInChaos > 0
      ? 1 / economy.rates.exaltedInChaos
      : divInEx / Math.max(1, divInChaos);

  const parsed = Number(rawValue.replace(',', '.'));
  const valid = Number.isFinite(parsed) && parsed > 0;

  const totalEx = !valid
    ? 0
    : unit === 'div'
    ? parsed * divInEx
    : unit === 'chaos'
    ? parsed * chaosInEx
    : parsed;

  const totalDiv = totalEx / Math.max(1, divInEx);
  const totalChaos = totalEx / Math.max(0.01, chaosInEx);

  let wholeDivs = Math.floor(totalDiv + 1e-9);
  let remainderEx = Math.round(totalEx - wholeDivs * divInEx);
  if (remainderEx >= Math.round(divInEx)) {
    wholeDivs += 1;
    remainderEx = 0;
  }

  let wholeChaos = Math.floor(totalChaos + 1e-9);
  let remExFromChaos = Math.round(totalEx - wholeChaos * chaosInEx);
  if (chaosInEx >= 1 && remExFromChaos >= Math.round(chaosInEx)) {
    wholeChaos += 1;
    remExFromChaos = 0;
  }

  const presets: Array<{ label: string; unit: InputCurrency; value: string }> = [
    { label: '0.25 Div', unit: 'div', value: '0.25' },
    { label: '0.5 Div', unit: 'div', value: '0.5' },
    { label: '1.5 Div', unit: 'div', value: '1.5' },
    { label: '2.5 Div', unit: 'div', value: '2.5' },
    { label: '50 Ex', unit: 'ex', value: '50' },
    { label: '100 Ex', unit: 'ex', value: '100' },
  ];

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      maxHeightClass="max-h-[78dvh]"
      header={
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-[#C8A45D]" />
            <div>
              <h3 className="poe-serif text-base font-bold text-[#E5C682]">
                Currency Split Calculator
              </h3>
              <p className="text-[11px] text-[#9E9587]">
                Live {economy?.league ?? 'PoE 2'} rates · 1 Div = {divInEx.toFixed(0)} Ex ={' '}
                {divInChaos.toFixed(1)} Chaos
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close currency calculator"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pb-2">
        {/* Input + Unit Switcher */}
        <div className="flex items-center gap-2">
          <input
            type="number"
            inputMode="decimal"
            value={rawValue}
            onChange={(e) => setRawValue(e.target.value)}
            placeholder="Amount..."
            aria-label="Currency amount"
            className="h-12 flex-1 rounded-xl border border-[#C8A45D]/50 bg-[#0B0B0D] px-3.5 font-mono text-base font-bold text-[#F3E5C8] focus:border-[#E5C682] focus:outline-none"
          />
          <div className="flex h-12 rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-1">
            {(['div', 'ex', 'chaos'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => setUnit(u)}
                className={`rounded-lg px-2.5 text-xs font-bold uppercase transition ${
                  unit === u
                    ? 'bg-[#C8A45D] text-[#0B0B0D]'
                    : 'text-[#9E9587] hover:text-[#E8E2D5]'
                }`}
              >
                {u === 'div' ? 'Div' : u === 'ex' ? 'Ex' : 'Chaos'}
              </button>
            ))}
          </div>
        </div>

        {/* Quick Presets */}
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setUnit(p.unit);
                setRawValue(p.value);
              }}
              className="shrink-0 rounded-full border border-[#2A2622] bg-[#141418] px-3 py-1 font-mono text-[11px] font-semibold text-[#CFC7B8] active:scale-95"
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Exact Console Trade Split Callout */}
        <div className="rounded-xl border border-[#C8A45D]/40 bg-[#C8A45D]/10 p-3.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#C8A45D]">
            <ArrowLeftRight className="h-3.5 w-3.5" />
            Exact Trade Change
          </div>
          <div className="mt-1.5 font-mono text-lg font-bold text-[#F6E2B3]">
            {valid
              ? wholeDivs > 0
                ? remainderEx > 0
                  ? `${wholeDivs} Div + ${remainderEx} Ex`
                  : `${wholeDivs} Div`
                : `${Math.round(totalEx)} Ex`
              : '—'}
          </div>
          {valid && wholeChaos > 0 && (
            <div className="mt-0.5 font-mono text-xs text-[#CFC7B8]">
              or {wholeChaos} Chaos{remExFromChaos > 0 ? ` + ${remExFromChaos} Ex` : ''}
            </div>
          )}
        </div>

        {/* Full 3-Currency Equivalents */}
        <div className="grid grid-cols-3 gap-2 font-mono">
          <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-2.5 text-center">
            <div className="text-[10px] uppercase text-[#8E867A]">Divine</div>
            <div className="mt-0.5 text-sm font-bold text-[#E5C682]">
              {valid ? totalDiv.toFixed(totalDiv >= 10 ? 2 : 3) : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-2.5 text-center">
            <div className="text-[10px] uppercase text-[#8E867A]">Exalted</div>
            <div className="mt-0.5 text-sm font-bold text-[#E8E2D5]">
              {valid ? totalEx.toFixed(totalEx >= 10 ? 0 : 1) : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-2.5 text-center">
            <div className="text-[10px] uppercase text-[#8E867A]">Chaos</div>
            <div className="mt-0.5 text-sm font-bold text-[#D6CFC2]">
              {valid ? totalChaos.toFixed(totalChaos >= 10 ? 1 : 2) : '—'}
            </div>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
}
