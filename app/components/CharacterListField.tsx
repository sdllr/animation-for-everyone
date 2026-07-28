'use client';
import CharacterCard from './CharacterCard';
import { emptyCharacter, type Character, type FieldStatus } from '@/types';

interface Props {
  characters: Character[];
  status?: FieldStatus;
  disabled?: boolean;  // 시작 잠금 — AI와 첫 대화 전까지 직접 입력 비활성
  onChange: (characters: Character[]) => void;
  onToggleConfirm?: () => void;
}

// 확정이 아닐 때만 표시하는 보조 배지 (FieldItem과 동일 규칙)
const STATUS_BADGE: Record<FieldStatus, { label: string; cls: string } | null> = {
  confirmed:  null,
  inferred:   { label: 'AI 추정',  cls: 'bg-blue-50 text-blue-500' },
  suggested:  { label: '변경 제안', cls: 'bg-amber-50 text-amber-600' },
  undecided:  null,
};

export default function CharacterListField({
  characters = [], status = 'undecided', disabled = false, onChange, onToggleConfirm,
}: Props) {
  const confirmed = status === 'confirmed';
  const badge = STATUS_BADGE[status];
  const locked = confirmed || disabled;  // 확정 또는 시작 잠금이면 편집 불가

  function update(id: string, patch: Partial<Character>) {
    onChange(characters.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }
  function remove(id: string) {
    onChange(characters.filter((c) => c.id !== id));
  }
  function add() {
    onChange([...characters, emptyCharacter()]);
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-[11px] font-semibold text-gray-500">주요 등장인물</label>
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

      {characters.length === 0 ? (
        <p className="text-[11px] text-gray-300 px-3 py-2 border border-dashed border-gray-200 rounded-lg">
          {disabled ? '—' : '아직 등장인물이 없어요. 아래에서 추가하거나 AI와 대화하면 채워져요.'}
        </p>
      ) : (
        <div className="space-y-2">
          {characters.map((c, i) => (
            <CharacterCard
              key={c.id}
              character={c}
              index={i + 1}
              locked={locked}
              onChange={(patch) => update(c.id, patch)}
              onRemove={() => remove(c.id)}
            />
          ))}
        </div>
      )}

      {!locked && (
        <button
          type="button"
          onClick={add}
          className="mt-2 flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
        >
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          인물 추가
        </button>
      )}
    </div>
  );
}
