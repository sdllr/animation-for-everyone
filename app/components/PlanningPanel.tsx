'use client';
import FieldItem from './FieldItem';
import CharacterListField from './CharacterListField';
import ProtagonistField from './ProtagonistField';
import type { Character, PlanningData, PlanningStatuses, WorkType } from '@/types';

const WORK_TYPE_OPTIONS: { value: WorkType; label: string }[] = [
  { value: 'undecided',   label: '미정' },
  { value: 'original',    label: '오리지널' },
  { value: 'adaptation',  label: '원작 각색' },
  { value: 'series',      label: '시리즈물' },
  { value: 'feature',     label: '장편(극장판)' },
];

// 문자열 값 필드만 일반 FieldItem으로 렌더한다 (protagonist·characters는 인물 카드라 별도 컴포넌트)
export type StringFieldKey = Exclude<keyof PlanningData, 'characters' | 'protagonist'>;

type FieldConfig = {
  key: StringFieldKey;
  label: string;
  rows?: number;
  placeholder?: string;
  type?: 'text' | 'select';
  options?: { value: string; label: string }[];
};

// 항목이 많아 한 줄로 늘어놓으면 성격이 다른 칸이 뒤섞여 읽기 힘들다.
// → 성격별 그룹으로 묶고(FIELD_GROUPS) 그룹 머리글을 스크롤 상단에 고정해 위치를 항상 보이게 한다.
// FIELDS 자체는 그룹 순서대로 평탄화한 목록 — 내보내기(lib/export.ts)와 라벨 조회가 이 순서를 그대로 쓴다.
export const FIELDS: FieldConfig[] = [
  // 개요
  { key: 'title',          label: '제목' },
  { key: 'workType',       label: '작품 유형', type: 'select', options: WORK_TYPE_OPTIONS },
  { key: 'genre',          label: '장르' },
  { key: 'tone',           label: '톤/분위기' },
  { key: 'logline',        label: '로그라인', rows: 2 },
  { key: 'synopsis',       label: '시놉시스', rows: 3 },
  { key: 'episodeCount',   label: '회차 수', placeholder: '예: 12' },
  { key: 'runtime',        label: '러닝타임 (1화 기준)', placeholder: '예: 24분' },
  // 기획 전략
  { key: 'planningIntent', label: '기획 의도', rows: 3, placeholder: '왜 지금 이 작품을 만드는가 — 배경·목표·전하려는 가치' },
  { key: 'theme',          label: '주제' },
  { key: 'differentiationPoint', label: '차별화 포인트', rows: 3, placeholder: '유사 작품 대비 이 기획만의 강점' },
  { key: 'targetAudience', label: '타깃 시청자', rows: 2, placeholder: '예: 15~24세 중심, 판타지 액션을 선호하는 시청자' },
  { key: 'visualStyle',    label: '비주얼 스타일' },
];

type FieldGroup = {
  id: string;
  icon: string;
  label: string;
  keys: StringFieldKey[];
  cards?: boolean;  // 인물 카드(주인공·등장인물)를 이 그룹에 붙인다 — FieldItem이 아니라 전용 컴포넌트라 따로 처리
};

const FIELD_GROUPS: FieldGroup[] = [
  { id: 'overview',  icon: '📋', label: '개요',      keys: ['title', 'workType', 'genre', 'tone', 'logline', 'synopsis', 'episodeCount', 'runtime'] },
  { id: 'strategy',  icon: '🎯', label: '기획 전략', keys: ['planningIntent', 'theme', 'differentiationPoint', 'targetAudience', 'visualStyle'] },
  { id: 'character', icon: '👤', label: '캐릭터',    keys: [], cards: true },
];

const FIELD_BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));

// 그룹이 화면 밖에 있어도 AI가 채운 걸 놓치지 않도록, 머리글에 미확정 개수를 띄운다.
// 뱃지 문구는 FieldItem의 항목별 뱃지와 같은 단어를 써서 같은 뜻으로 읽히게 한다.
function groupStatusKeys(g: FieldGroup): string[] {
  return g.cards ? [...g.keys, 'protagonist', 'characters'] : g.keys;
}

interface Props {
  planning: PlanningData;
  statuses: PlanningStatuses;
  locked?: boolean;  // 시작 잠금 — AI와 첫 대화 전까지 직접 입력 비활성
  onChange: (key: StringFieldKey, value: string) => void;
  onProtagonistChange: (protagonist: Character) => void;
  onCharactersChange: (characters: Character[]) => void;
  onToggleConfirm: (key: keyof PlanningData) => void;
}

export default function PlanningPanel({ planning, statuses, locked = false, onChange, onProtagonistChange, onCharactersChange, onToggleConfirm }: Props) {
  return (
    <div className="w-full h-full flex flex-col bg-white overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100">
        <h2 className="text-sm font-bold text-gray-800">기획 정보</h2>
        <p className="text-xs text-gray-400 mt-0.5">대화하거나 자료를 올리면 자동으로 채워져요</p>
      </div>
      <div className="flex-1 overflow-y-auto">
        {locked && (
          <div className="mx-5 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
            <p className="text-[11px] text-amber-700 leading-relaxed">🔒 왼쪽 채팅에서 AI와 대화를 시작하면 직접 편집할 수 있어요</p>
          </div>
        )}
        {FIELD_GROUPS.map((g) => {
          const keys = groupStatusKeys(g);
          const inferred  = keys.filter((k) => statuses[k] === 'inferred').length;
          const suggested = keys.filter((k) => statuses[k] === 'suggested').length;
          return (
            <section key={g.id}>
              {/* 스크롤해도 현재 구역이 상단에 남도록 고정 (반투명 + blur로 아래 내용과 구분) */}
              <div className="sticky top-0 z-10 flex items-center gap-2 px-5 py-2 bg-white/90 backdrop-blur-sm border-b border-gray-100">
                <h3 className="text-[11px] font-bold text-gray-700">{g.icon} {g.label}</h3>
                {suggested > 0 && (
                  <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-600">변경 제안 {suggested}</span>
                )}
                {inferred > 0 && (
                  <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-blue-50 text-blue-500">AI 추정 {inferred}</span>
                )}
              </div>
              <div className="px-5 py-4 space-y-4">
                {g.keys.map((key) => {
                  const f = FIELD_BY_KEY.get(key)!;
                  return (
                    <FieldItem
                      key={f.key}
                      label={f.label}
                      value={planning[f.key]}
                      status={statuses[f.key]}
                      rows={f.rows}
                      placeholder={f.placeholder}
                      type={f.type}
                      options={f.options}
                      disabled={locked}
                      onChange={(v) => onChange(f.key, v)}
                      onToggleConfirm={() => onToggleConfirm(f.key)}
                    />
                  );
                })}
                {g.cards && (
                  <>
                    <ProtagonistField
                      protagonist={planning.protagonist}
                      status={statuses.protagonist}
                      disabled={locked}
                      onChange={onProtagonistChange}
                      onToggleConfirm={() => onToggleConfirm('protagonist')}
                    />
                    <CharacterListField
                      characters={planning.characters ?? []}
                      status={statuses.characters}
                      disabled={locked}
                      onChange={onCharactersChange}
                      onToggleConfirm={() => onToggleConfirm('characters')}
                    />
                  </>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
