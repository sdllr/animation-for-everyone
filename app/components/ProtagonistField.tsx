'use client';
import CharacterCard from './CharacterCard';
import { emptyCharacter, type Character, type FieldStatus } from '@/types';

interface Props {
  protagonist: Character;
  status?: FieldStatus;
  disabled?: boolean;
  onChange: (protagonist: Character) => void;
  onToggleConfirm?: () => void;
}

const STATUS_BADGE: Record<FieldStatus, { label: string; cls: string } | null> = {
  confirmed:  null,
  inferred:   { label: 'AI 추정',  cls: 'bg-blue-50 text-blue-500' },
  suggested:  { label: '변경 제안', cls: 'bg-amber-50 text-amber-600' },
  undecided:  null,
};

// 주인공 — 등장인물과 같은 이름/설명/특징 카드 (단독 1장)
export default function ProtagonistField({
  protagonist, status = 'undecided', disabled = false, onChange, onToggleConfirm,
}: Props) {
  const confirmed = status === 'confirmed';
  const badge = STATUS_BADGE[status];
  const locked = confirmed || disabled;
  const value = protagonist ?? emptyCharacter();

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-[11px] font-semibold text-gray-500">주인공</label>
        <div className="flex items-center gap-1.5">
          {!confirmed && badge && (
            <span className={`text-[9px] font-medium px-1.5 py-0.5 rounded ${badge.cls}`}>{badge.label}</span>
          )}
          {onToggleConfirm && !disabled && (
            <button
              type="button"
              onClick={onToggleConfirm}
              className={`flex items-center gap-1 text-[9px] font-medium px-1.5 py-0.5 rounded transition-colors ${
                confirmed
                  ? 'bg-emerald-50 text-emerald-600'
                  : 'text-gray-400 hover:text-emerald-600 border border-gray-200'
              }`}
            >
              <span className={`inline-flex items-center justify-center w-3 h-3 rounded-[3px] border ${
                confirmed ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-gray-300'
              }`}>
                {confirmed && (
                  <svg viewBox="0 0 24 24" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth={4}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </span>
              확정
            </button>
          )}
        </div>
      </div>
      <CharacterCard
        character={value}
        locked={locked}
        onChange={(patch) => onChange({ ...value, ...patch })}
      />
    </div>
  );
}
