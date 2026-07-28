'use client';
import type { Character } from '@/types';

interface Props {
  character: Character;
  locked?: boolean;       // 확정/시작 잠금 — 편집 불가
  index?: number;         // 목록에서의 순번 (주인공 단독 카드면 생략)
  onChange: (patch: Partial<Character>) => void;
  onRemove?: () => void;  // 목록 항목만 삭제 버튼 표시
}

// 이름 / 설명 / 특징 3칸으로 나눈 인물 카드. 주인공 단독 카드와 등장인물 목록이 공유한다.
export default function CharacterCard({ character, locked = false, index, onChange, onRemove }: Props) {
  const inputCls = locked
    ? 'bg-transparent border-transparent text-gray-600 cursor-not-allowed'
    : 'bg-white border-gray-200 text-gray-700 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100';

  return (
    <div className={`rounded-lg border px-2.5 py-2 ${locked ? 'bg-emerald-50/40 border-emerald-200' : 'bg-gray-50 border-gray-200'}`}>
      {/* 이름 줄 — 순번 + 이름 + 삭제 */}
      <div className="flex items-center gap-1.5">
        {index != null && <span className="text-[9px] font-semibold text-gray-400 shrink-0 w-3 text-center">{index}</span>}
        <input
          value={character.name}
          readOnly={locked}
          placeholder="이름 / 역할"
          onChange={(e) => onChange({ name: e.target.value })}
          className={`flex-1 min-w-0 border rounded-md px-2 py-1 text-xs font-medium placeholder-gray-300 outline-none transition-colors ${inputCls}`}
        />
        {onRemove && !locked && (
          <button
            type="button"
            onClick={onRemove}
            title="이 인물 삭제"
            className="shrink-0 text-gray-300 hover:text-rose-500 transition-colors p-0.5"
          >
            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {/* 설명 / 특징 2칸 */}
      <div className="mt-1.5 space-y-1.5">
        <label className="block">
          <span className="text-[9px] font-semibold text-gray-400">설명</span>
          <textarea
            value={character.description}
            rows={2}
            readOnly={locked}
            placeholder="스토리상 역할·서사적 위치"
            onChange={(e) => onChange({ description: e.target.value })}
            className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs placeholder-gray-300 outline-none transition-colors ${inputCls}`}
          />
        </label>
        <label className="block">
          <span className="text-[9px] font-semibold text-gray-400">특징</span>
          <textarea
            value={character.traits}
            rows={2}
            readOnly={locked}
            placeholder="성격·외형 등 특징"
            onChange={(e) => onChange({ traits: e.target.value })}
            className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs placeholder-gray-300 outline-none transition-colors ${inputCls}`}
          />
        </label>
      </div>
    </div>
  );
}
