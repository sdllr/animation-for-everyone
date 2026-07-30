'use client';
import { useState } from 'react';
import type {
  SeriesPlan, EpisodePlan, PlanningData, SeriesProposal, SeriesArc,
  FitVerdict, EpisodeOptionalField,
} from '@/types';
import { EPISODE_OPTIONAL_FIELDS } from '@/types';
import { MODELS, type ModelId } from '@/lib/models';

// 분량 적합도 배지 — 목표 러닝타임에 원작 범위가 들어가는지 한눈에 보이게
const FIT_CLS: Record<FitVerdict, string> = {
  여유: 'bg-sky-50 text-sky-700 border-sky-200',
  적정: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  과밀: 'bg-amber-50 text-amber-700 border-amber-200',
  // '부족'은 구성으로 해결되지 않는다 (아카이브를 더 채우거나 목표 회차를 줄여야 함) — 가장 강하게 표시
  부족: 'bg-rose-50 text-rose-700 border-rose-200',
};

interface Props {
  seriesPlan: SeriesPlan;
  planning: PlanningData;      // 목표 분량 표시용
  hasArchive: boolean;         // 원작 아카이브(권/화)가 정리되어 있는가
  model: ModelId;
  onModelChange: (m: ModelId) => void;
  generating: boolean;
  note: string;                // 마지막 제안 설명 텍스트
  proposals: SeriesProposal[]; // A/B/C 구성 방향안
  expandingLabel: string | null; // 회차 배분 중인 안 라벨
  progress: string;              // 아크별 생성 진행 상황 ('' 이면 진행 중 아님)
  arcBusy: number | null;        // 개별 재생성 중인 아크 인덱스
  episodeFields: EpisodeOptionalField[];  // 화별 구성표에 넣을 선택 항목
  onEpisodeFieldsChange: (fields: EpisodeOptionalField[]) => void;
  onGenerate: () => void;
  onChooseProposal: (p: SeriesProposal) => void;
  onRegenerateArc: (arcIndex: number) => void;
  onUpdateEpisode: (id: string, patch: Partial<EpisodePlan>) => void;
  onRemoveEpisode: (id: string) => void;
  onAddEpisode: () => void;
  onGoArchive: () => void;     // 원작 아카이브 탭으로 이동
  // 목표 분량을 여기서도 고칠 수 있게 한다. 값을 따로 두지 않고 기획 데이터를 그대로 쓰므로
  // 기획 탭과 항상 같은 값이다 — 두 곳을 맞추는 동기화 코드가 필요 없다.
  onPlanningChange: (key: 'episodeCount' | 'runtime', value: string) => void;
}

export default function SeriesPanel({
  seriesPlan, planning, hasArchive, model, onModelChange,
  generating, note, proposals, expandingLabel, progress, arcBusy,
  episodeFields, onEpisodeFieldsChange,
  onGenerate, onChooseProposal, onRegenerateArc,
  onUpdateEpisode, onRemoveEpisode, onAddEpisode, onGoArchive, onPlanningChange,
}: Props) {
  const episodes = seriesPlan.episodes ?? [];
  const arcs = seriesPlan.arcs ?? [];
  const [openEpisode, setOpenEpisode] = useState<string | null>(null);   // 펼쳐서 편집 중인 회차
  const [closedArcs, setClosedArcs] = useState<Set<number>>(new Set());  // 접어둔 아크

  const toggleArc = (i: number) => {
    setClosedArcs((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });
  };

  // 아크별로 회차를 묶는다. arcIndex가 없는 구버전 데이터는 마지막 '기타' 묶음으로 모은다.
  const groups: { arc: SeriesArc | null; index: number; items: EpisodePlan[] }[] = [];
  if (arcs.length > 0) {
    arcs.forEach((arc, i) => groups.push({ arc, index: i, items: episodes.filter((e) => e.arcIndex === i) }));
  }
  const ungrouped = episodes.filter((e) => e.arcIndex === undefined || e.arcIndex >= arcs.length);
  if (ungrouped.length > 0) groups.push({ arc: null, index: -1, items: ungrouped });
  // 러닝타임은 "24분" 형태로 저장한다 (기획 탭·AI 프롬프트에서 단위가 보여야 해서).
  // 기획 탭에서 "약 24분"처럼 자유롭게 적었을 수도 있으므로 숫자만 관대하게 뽑아 쓴다.
  const runtimeMinutes = (planning.runtime ?? '').match(/\d+/)?.[0] ?? '';
  // 이미 만들어진 구성표는 그때 고른 항목대로 보여준다 (지금 체크박스와 어긋나도 데이터를 숨기지 않게)
  const shownFields = seriesPlan.fields ?? episodeFields;
  const has = (k: EpisodeOptionalField) => shownFields.includes(k);

  const toggleField = (k: EpisodeOptionalField) => {
    onEpisodeFieldsChange(
      episodeFields.includes(k) ? episodeFields.filter((f) => f !== k) : [...episodeFields, k],
    );
  };
  // 회차 수와 러닝타임이 있어야 "원작 몇 권이 몇 화에 들어가는지"를 숫자로 환산할 수 있다.
  // 없으면 AI가 분량을 임의로 가정해 커버 범위·시즌 경계가 근거 없이 나온다.
  // 숫자가 있어야 환산이 되므로 "미정"처럼 글자만 있는 경우는 없는 것으로 본다.
  const hasLength = /\d/.test(planning.episodeCount ?? '') && /\d/.test(planning.runtime ?? '');
  const blockReason = !hasArchive ? '원작 아카이브를 먼저 정리해주세요'
    : !hasLength ? '회차 수와 러닝타임을 먼저 채워주세요' : '';

  const inputCls = 'bg-white border-gray-200 text-gray-700 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100';
  const busy = generating || expandingLabel !== null || arcBusy !== null;

  // 고른 안이 지금 보이는 3안 목록 안에 있는지 — 라벨(A·B·C)은 새 batch에도 다시 붙으므로 id로 본다.
  // 구성표가 이 3안으로 만든 것인지 판단하는 기준이 된다.
  const appliedInList = proposals.length > 0
    && proposals.some((p) => p.id === seriesPlan.appliedProposal?.id);

  // 회차는 아크마다 따로 만든다(한 번에 다 만들면 AI 응답 한도에 걸려 잘린다). 그래서 첫 아크만
  // 채운 상태가 "48화로 잡았는데 12화만 나왔다"로 읽힌다 — 몇 개가 남았는지 항상 보이게 한다.
  const filledArcs = arcs.filter((_, i) => episodes.some((e) => e.arcIndex === i)).length;
  const emptyArcs = arcs.length - filledArcs;
  const targetEpisodes = Number((planning.episodeCount ?? '').match(/\d+/)?.[0] ?? 0);

  return (
    <div className="w-full h-full flex flex-col bg-white overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100">
        <h2 className="text-sm font-bold text-gray-800">시리즈 구성</h2>
        <p className="text-xs text-gray-400 mt-0.5">구성 방향 3안 비교 → 고른 안으로 아크 구조 → 아크별 회차 채우기</p>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* 목표 분량 + 제안 실행 */}
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
          {/* 목표 분량은 기획 탭 값이지만, 구성의 전제라서 여기서도 바로 고칠 수 있게 둔다.
              같은 planning 데이터를 쓰므로 한쪽에서 고치면 다른 쪽에도 그대로 반영된다. */}
          <div className="flex items-end gap-2 flex-wrap">
            <span className="text-[11px] font-semibold text-gray-500 pb-1.5">목표 분량</span>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] text-gray-400">회차 수</span>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={(planning.episodeCount ?? '').match(/\d+/)?.[0] ?? ''}
                  placeholder="12"
                  disabled={busy}
                  onChange={(e) => onPlanningChange('episodeCount', e.target.value.replace(/\D/g, ''))}
                  className={`w-20 border rounded-md px-2 py-1 text-xs outline-none transition-colors disabled:opacity-50 ${
                    planning.episodeCount?.trim() ? inputCls : 'bg-white border-amber-300 text-gray-700 focus:border-amber-400 focus:ring-2 focus:ring-amber-100'
                  }`}
                />
                <span className="text-[10px] text-gray-500">화</span>
              </div>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] text-gray-400">러닝타임 (1화 기준)</span>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={runtimeMinutes}
                  placeholder="24"
                  disabled={busy}
                  // 저장은 "24분"으로 — 기획 탭과 AI 프롬프트에서 단위 없이 숫자만 보이면 해석이 갈린다
                  onChange={(e) => {
                    const n = e.target.value.replace(/\D/g, '');
                    onPlanningChange('runtime', n ? `${n}분` : '');
                  }}
                  className={`w-20 border rounded-md px-2 py-1 text-xs outline-none transition-colors disabled:opacity-50 ${
                    runtimeMinutes ? inputCls : 'bg-white border-amber-300 text-gray-700 focus:border-amber-400 focus:ring-2 focus:ring-amber-100'
                  }`}
                />
                <span className="text-[10px] text-gray-500">분</span>
              </div>
            </label>
            <span className="text-[10px] text-gray-400 pb-1.5">기획 탭과 같은 값이에요</span>
          </div>

          {/* 구성표에 넣을 항목 — 필수 2개는 고정, 나머지 4개는 선택 */}
          <div className="mt-3 pt-3 border-t border-gray-200">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-semibold text-gray-500">구성표 항목</span>
              <span className="text-[10px] bg-gray-200 text-gray-600 rounded-full px-2 py-0.5">원작 사용 범위</span>
              <span className="text-[10px] bg-gray-200 text-gray-600 rounded-full px-2 py-0.5">핵심 사건</span>
              <span className="text-[10px] text-gray-400">항상 포함</span>
            </div>
            <div className="flex items-center gap-3 mt-2 flex-wrap">
              {EPISODE_OPTIONAL_FIELDS.map((f) => (
                <label
                  key={f.key}
                  title={f.hint}
                  className={`flex items-center gap-1.5 text-[11px] cursor-pointer select-none transition-colors ${
                    episodeFields.includes(f.key) ? 'text-gray-700' : 'text-gray-400'
                  } ${busy ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={episodeFields.includes(f.key)}
                    disabled={busy}
                    onChange={() => toggleField(f.key)}
                    className="w-3.5 h-3.5 rounded border-gray-300 text-emerald-500 focus:ring-emerald-400 accent-emerald-500 disabled:cursor-not-allowed"
                  />
                  {f.label}
                </label>
              ))}
            </div>
            <p className="text-[10px] text-gray-400 mt-1.5">체크한 항목만 AI가 채워요. 적게 고를수록 각 항목이 더 촘촘해집니다.</p>
          </div>

          <div className="flex items-center gap-2 mt-3 flex-wrap">
            <span className="text-[11px] text-gray-500">구성 모델</span>
            <select
              value={model}
              onChange={(e) => onModelChange(e.target.value as ModelId)}
              disabled={busy}
              className="text-xs border border-gray-200 rounded-lg px-2 py-1 bg-white text-gray-700 outline-none focus:border-emerald-400 disabled:opacity-50"
            >
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={onGenerate}
              disabled={busy || !hasArchive || !hasLength}
              title={blockReason}
              className="ml-auto px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors"
            >
              {generating ? '구성안 만드는 중…' : proposals.length > 0 || episodes.length > 0 ? '구성안 다시 받기' : '구성방향 제안받기'}
            </button>
          </div>

          {hasArchive && !hasLength && (
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3 leading-relaxed">
              구성 방향은 <b>원작 분량이 목표 러닝타임에 들어가는지</b>를 숫자로 따져서 나눠요. 비어 있으면 AI가 분량을 임의로 가정해 커버 범위가 근거 없이 정해지니, 위 두 칸을 먼저 채워주세요.
            </p>
          )}

          {!hasArchive && (
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3 leading-relaxed">
              원작 사용 범위 제안은 정리된 원작 권/화 요약을 근거로 해요.{' '}
              <button type="button" onClick={onGoArchive} className="underline font-semibold hover:text-amber-800">
                원작 아카이브 탭
              </button>
              에서 원작을 먼저 정리해주세요.
            </p>
          )}
        </div>

        {/* 아크별 생성 진행 상황 — 48화짜리는 여러 번 호출하므로 어디까지 갔는지 보여준다 */}
        {progress && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0 animate-spin text-emerald-500" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" d="M12 3a9 9 0 1 0 9 9" />
            </svg>
            <p className="text-[11px] font-medium text-emerald-800">{progress}</p>
          </div>
        )}

        {note && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
            <p className="text-[11px] text-emerald-800 leading-relaxed whitespace-pre-wrap">{note}</p>
          </div>
        )}

        {/* A/B/C 구성 방향안 — 커버 범위·분량 환산·시즌 마무리를 나란히 비교 */}
        {proposals.length > 0 && (
          <div>
            <p className="text-[11px] font-semibold text-gray-500 mb-2">구성 방향 비교 — 하나를 고르면 아크 구조를 짜요</p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 items-start">
              {proposals.map((p) => {
                // 선택 표시는 라벨이 아니라 방향안 id로 맞춘다. 라벨(A·B·C)은 새로 받은 3안에도
                // 그대로 다시 붙으므로, 라벨로 비교하면 "구성안 다시 받기" 후 내용이 전혀 다른
                // 새 B안이 예전에 고른 B안인 것처럼 선택돼 보인다.
                const chosen = !!seriesPlan.appliedProposal && seriesPlan.appliedProposal.id === p.id;
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border bg-white px-4 py-3 shadow-sm flex flex-col gap-2.5 transition-colors ${
                      chosen ? 'border-emerald-400 ring-2 ring-emerald-100' : 'border-gray-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-800 text-white">{p.label}안</span>
                      <span className="text-xs font-semibold text-gray-800">{p.title}</span>
                      <span className={`text-[10px] font-semibold border rounded-full px-1.5 py-0.5 ml-auto ${FIT_CLS[p.fitVerdict]}`}>
                        분량 {p.fitVerdict}
                      </span>
                    </div>

                    {p.approach && <p className="text-[11px] text-gray-600 leading-relaxed">{p.approach}</p>}

                    {p.coverage && (
                      <div>
                        <p className="text-[9px] font-semibold text-emerald-600">커버 범위</p>
                        <p className="text-[11px] text-gray-700 leading-relaxed">{p.coverage}</p>
                      </div>
                    )}

                    {p.runtimeBasis && (
                      <div className="rounded-lg bg-gray-50 border border-gray-100 px-2.5 py-2">
                        <p className="text-[9px] font-semibold text-gray-500">러닝타임 환산 근거</p>
                        <p className="text-[11px] text-gray-600 leading-relaxed mt-0.5 whitespace-pre-wrap">{p.runtimeBasis}</p>
                      </div>
                    )}

                    {p.seasonEnding && (
                      <div className="rounded-lg bg-indigo-50/60 border border-indigo-100 px-2.5 py-2">
                        <p className="text-[9px] font-semibold text-indigo-600">시즌 마무리 · 남기는 궁금증</p>
                        <p className="text-[11px] text-indigo-900 leading-relaxed mt-0.5 whitespace-pre-wrap">{p.seasonEnding}</p>
                      </div>
                    )}

                    {(p.pros.length > 0 || p.cons.length > 0) && (
                      <div className="space-y-0.5">
                        {p.pros.map((pro, i) => (
                          <p key={`pro-${i}`} className="text-[10px] text-emerald-600 leading-relaxed">✓ {pro}</p>
                        ))}
                        {p.cons.map((con, i) => (
                          <p key={`con-${i}`} className="text-[10px] text-rose-400 leading-relaxed">✗ {con}</p>
                        ))}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => onChooseProposal(p)}
                      disabled={busy}
                      className={`mt-auto px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        chosen
                          ? 'bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-50'
                          : 'bg-emerald-500 hover:bg-emerald-600 text-white'
                      }`}
                    >
                      {expandingLabel === p.label ? '구조 짜는 중…' : chosen ? '이 안으로 구조 다시 짜기' : `${p.label}안으로 구조 짜기`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 새 3안을 받았는데 예전 구성표가 아래 그대로 남아 있으면, 이미 확정된 것처럼 보인다.
            지우면 작업물이 날아가니 지우지 않고, 아직 고르기 전이라는 것만 분명히 알린다. */}
        {/* 아래 구성표가 지금 보이는 3안과 짝이 맞지 않을 때만 경고한다.
            고른 안이 목록에 있으면 그 표는 이 3안으로 만든 것이므로 낡은 게 아니다. */}
        {!appliedInList && groups.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
            <p className="text-[11px] text-amber-800 leading-relaxed">
              아래는 <strong>이전에 만든 구성표</strong>예요. 위 3안 중 하나를 골라 &ldquo;회차 짜기&rdquo;를 눌러야 새 구성이 만들어지고, 그때 이 표가 대체됩니다.
            </p>
          </div>
        )}

        {/* 구성 총평 + 적용된 안의 근거 — 구성표만 봐도 왜 이 배분인지 남도록 */}
        {episodes.length > 0 && (seriesPlan.appliedLabel || seriesPlan.overview) && (
          <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 space-y-2.5">
            {seriesPlan.appliedLabel && (
              <p className="text-[11px] font-semibold text-gray-700">
                적용된 구성 — {seriesPlan.appliedLabel}안 {seriesPlan.appliedTitle}
              </p>
            )}
            {seriesPlan.overview && (
              <div>
                <p className="text-[9px] font-semibold text-gray-400">구성 총평</p>
                <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap">{seriesPlan.overview}</p>
              </div>
            )}
            {seriesPlan.runtimeBasis && (
              <div>
                <p className="text-[9px] font-semibold text-gray-400">이 범위로 끊은 근거</p>
                <p className="text-[11px] text-gray-600 leading-relaxed whitespace-pre-wrap">{seriesPlan.runtimeBasis}</p>
              </div>
            )}
            {seriesPlan.seasonEnding && (
              <div>
                <p className="text-[9px] font-semibold text-indigo-500">시즌 마무리 · 남기는 궁금증</p>
                <p className="text-[11px] text-gray-600 leading-relaxed whitespace-pre-wrap">{seriesPlan.seasonEnding}</p>
              </div>
            )}
          </div>
        )}

        {/* 아크 진행 상황 — 회차를 아크마다 하나씩 만들어야 하므로, 남은 아크 수와
            현재/목표 화수를 같이 보여줘야 "왜 목표보다 적게 나왔지"로 읽히지 않는다. */}
        {arcs.length > 0 && emptyArcs > 0 && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2">
            <p className="text-[11px] text-sky-900 leading-relaxed">
              아크 {arcs.length}개 중 <strong>{filledArcs}개 채움 · {emptyArcs}개 남음</strong>
              {targetEpisodes > 0 && <> — 현재 <strong>{episodes.length}화</strong> / 목표 {targetEpisodes}화</>}
            </p>
            <p className="text-[11px] text-sky-800 leading-relaxed mt-1">
              회차는 아크마다 따로 만들어요 (한 번에 다 만들면 AI 응답이 중간에 잘려요).
              아직 비어 있는 아크의 <strong>&ldquo;회차 만들기&rdquo;</strong>를 차례로 눌러 목표 화수까지 채워주세요.
            </p>
          </div>
        )}

        {/* 아크는 다 찼는데 화수가 목표와 어긋난 경우 — AI가 아크별로 적게/많게 만든 것이므로
            해당 아크만 "다시 만들기"로 손보게 알려준다. */}
        {arcs.length > 0 && emptyArcs === 0 && targetEpisodes > 0 && episodes.length !== targetEpisodes && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
            <p className="text-[11px] text-amber-800 leading-relaxed">
              아크는 모두 채웠지만 <strong>총 {episodes.length}화</strong>로 목표 {targetEpisodes}화와 달라요.
              화수가 어긋난 아크의 &ldquo;다시 만들기&rdquo;를 누르거나, 아래에서 회차를 직접 추가·삭제해 맞춰주세요.
            </p>
          </div>
        )}

        {/* 화별 구성표 — 아크로 묶고, 클릭한 행만 펼쳐서 편집.
            아크만 있고 회차가 아직 없어도(생성 실패 등) 목록을 그려야 "회차 만들기"를 누를 수 있다. */}
        {groups.length === 0 ? (
          proposals.length === 0 && (
            <p className="text-[11px] text-gray-300 px-3 py-6 border border-dashed border-gray-200 rounded-lg text-center">
              아직 구성이 없어요. 위에서 &ldquo;구성방향 제안받기&rdquo;를 눌러보세요.
            </p>
          )
        ) : (
          <div className="space-y-3">
            {groups.map(({ arc, index, items }) => {
              const closed = closedArcs.has(index);
              return (
                <div key={arc?.id ?? 'ungrouped'} className="rounded-xl border border-gray-200 bg-white overflow-hidden">
                  {/* 아크 헤더 — 접기/펼치기 + 이 아크만 다시 만들기 */}
                  <div className="flex items-start gap-2 px-4 py-2.5 bg-gray-50">
                    <button
                      type="button"
                      onClick={() => toggleArc(index)}
                      className="flex items-start gap-2 min-w-0 flex-1 text-left group"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className={`w-3.5 h-3.5 mt-0.5 shrink-0 text-gray-400 transition-transform ${closed ? '' : 'rotate-90'}`}
                        fill="none" stroke="currentColor" strokeWidth={2}
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="text-xs font-bold text-gray-800 group-hover:text-gray-900">
                            {arc ? (arc.name || `아크 ${index + 1}`) : '아크 미지정'}
                          </span>
                          {arc?.episodeRange && (
                            <span className="text-[10px] bg-white border border-gray-200 text-gray-600 rounded-full px-1.5 py-0.5">
                              {arc.episodeRange}
                            </span>
                          )}
                          <span className={`text-[10px] ${items.length === 0 ? 'text-amber-600 font-semibold' : 'text-gray-400'}`}>
                            {items.length === 0 ? '비어 있음' : `${items.length}화`}
                          </span>
                        </div>
                        {!closed && arc && (arc.conflict || arc.goal) && (
                          <div className="mt-1 space-y-0.5">
                            {arc.conflict && <p className="text-[10px] text-gray-500">갈등 — {arc.conflict}</p>}
                            {arc.goal && <p className="text-[10px] text-emerald-600">도달점 — {arc.goal}</p>}
                          </div>
                        )}
                      </div>
                    </button>

                    {/* 아크 단위 재생성 — 실패했거나 마음에 안 드는 아크만 다시 만든다 */}
                    {arc && (
                      <button
                        type="button"
                        onClick={() => onRegenerateArc(index)}
                        disabled={busy || arcBusy !== null}
                        className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                          items.length === 0
                            ? 'bg-emerald-500 hover:bg-emerald-600 text-white'
                            : 'bg-white border border-gray-200 text-gray-500 hover:text-gray-700 hover:border-gray-300'
                        }`}
                      >
                        {arcBusy === index ? '만드는 중…' : items.length === 0 ? '회차 만들기' : '다시 만들기'}
                      </button>
                    )}
                  </div>

                  {!closed && items.length === 0 && (
                    <p className="text-[11px] text-gray-400 px-4 py-4 text-center">
                      {arc ? '이 아크는 아직 비어 있어요. 위 “회차 만들기”를 눌러주세요.' : '회차가 없어요.'}
                    </p>
                  )}

                  {!closed && items.map((ep) => {
                    const open = openEpisode === ep.id;
                    return (
                      <div key={ep.id} className="border-t border-gray-100">
                        {/* 접힌 행 — 화 / 부제 / 핵심 사건 */}
                        <div
                          onClick={() => setOpenEpisode(open ? null : ep.id)}
                          className={`flex items-center gap-3 px-4 py-2 cursor-pointer transition-colors ${
                            open ? 'bg-emerald-50/60' : 'hover:bg-gray-50'
                          }`}
                        >
                          <span className="w-9 shrink-0 text-[11px] font-bold text-gray-700 text-right tabular-nums">
                            {ep.number || '—'}
                          </span>
                          <span className="w-40 shrink-0 text-[11px] font-medium text-gray-800 truncate">
                            {ep.title || <span className="text-gray-300">부제 없음</span>}
                          </span>
                          <span className="flex-1 min-w-0 text-[11px] text-gray-500 truncate">
                            {ep.summary || <span className="text-gray-300">핵심 사건 없음</span>}
                          </span>
                          <svg
                            viewBox="0 0 24 24"
                            className={`w-3 h-3 shrink-0 text-gray-300 transition-transform ${open ? 'rotate-90' : ''}`}
                            fill="none" stroke="currentColor" strokeWidth={2}
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                          </svg>
                        </div>

                        {/* 펼친 행 — 전체 항목 편집 */}
                        {open && (
                          <div className="px-4 pb-3 pt-1 bg-emerald-50/30">
                            <div className="flex items-center gap-2 mb-2">
                              <input
                                value={ep.number}
                                placeholder="화"
                                onChange={(e) => onUpdateEpisode(ep.id, { number: e.target.value })}
                                className={`w-12 shrink-0 border rounded-md px-1.5 py-1 text-xs text-center font-semibold outline-none transition-colors ${inputCls}`}
                              />
                              <span className="text-[10px] text-gray-400 shrink-0">화</span>
                              <input
                                value={ep.title}
                                placeholder="부제"
                                onChange={(e) => onUpdateEpisode(ep.id, { title: e.target.value })}
                                className={`flex-1 min-w-0 border rounded-md px-2 py-1 text-xs font-medium outline-none transition-colors ${inputCls}`}
                              />
                              <button
                                type="button"
                                onClick={() => { onRemoveEpisode(ep.id); setOpenEpisode(null); }}
                                title="이 회차 삭제"
                                className="shrink-0 text-gray-300 hover:text-rose-500 transition-colors p-0.5"
                              >
                                <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>
                              </button>
                            </div>

                            <label className="block mb-1.5">
                              <span className="text-[9px] font-semibold text-emerald-600">원작 사용 범위</span>
                              <input
                                value={ep.sourceRange}
                                placeholder="예: 1~2권 (1~8화)"
                                onChange={(e) => onUpdateEpisode(ep.id, { sourceRange: e.target.value })}
                                className={`mt-0.5 w-full border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                              />
                            </label>

                            <label className="block mb-1.5">
                              <span className="text-[9px] font-semibold text-gray-400">핵심 사건</span>
                              <textarea
                                value={ep.summary}
                                rows={2}
                                placeholder="이 화에서 다룰 핵심 사건"
                                onChange={(e) => onUpdateEpisode(ep.id, { summary: e.target.value })}
                                className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                              />
                            </label>

                            {has('keyLocations') && (
                              <label className="block mb-1.5">
                                <span className="text-[9px] font-semibold text-gray-400">주요 장소</span>
                                <input
                                  value={ep.keyLocations}
                                  placeholder="예: 왕도 시장, 지하 투기장"
                                  onChange={(e) => onUpdateEpisode(ep.id, { keyLocations: e.target.value })}
                                  className={`mt-0.5 w-full border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                                />
                              </label>
                            )}

                            {has('hook') && (
                              <label className="block mb-1.5">
                                <span className="text-[9px] font-semibold text-indigo-500">훅·클리프행어</span>
                                <textarea
                                  value={ep.hook}
                                  rows={2}
                                  placeholder="이 화 마지막 장면이 남기는 궁금증"
                                  onChange={(e) => onUpdateEpisode(ep.id, { hook: e.target.value })}
                                  className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                                />
                              </label>
                            )}

                            {has('adaptationNote') && (
                              <label className="block mb-1.5">
                                <span className="text-[9px] font-semibold text-gray-400">각색 메모</span>
                                <textarea
                                  value={ep.adaptationNote}
                                  rows={2}
                                  placeholder="취사선택·압축·재배치·신설 판단"
                                  onChange={(e) => onUpdateEpisode(ep.id, { adaptationNote: e.target.value })}
                                  className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                                />
                              </label>
                            )}

                            {has('productionNote') && (
                              <label className="block">
                                <span className="text-[9px] font-semibold text-amber-600">제작 난이도 메모</span>
                                <textarea
                                  value={ep.productionNote}
                                  rows={2}
                                  placeholder="신규 배경·대규모 액션·캐릭터 일관성 리스크"
                                  onChange={(e) => onUpdateEpisode(ep.id, { productionNote: e.target.value })}
                                  className={`mt-0.5 w-full resize-y min-h-[2rem] border rounded-md px-2 py-1 text-xs outline-none transition-colors ${inputCls}`}
                                />
                              </label>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}

        {/* 정보 공개 설계 · 리스크 및 보완 — 구성표 아래 설계 노트 */}
        {episodes.length > 0 && (seriesPlan.infoReveal || seriesPlan.risks) && (
          <div className="grid gap-2.5 md:grid-cols-2 items-start">
            {seriesPlan.infoReveal && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/50 px-4 py-3">
                <p className="text-[11px] font-semibold text-sky-700 mb-1">정보 공개 설계</p>
                <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap">{seriesPlan.infoReveal}</p>
              </div>
            )}
            {seriesPlan.risks && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3">
                <p className="text-[11px] font-semibold text-amber-700 mb-1">리스크 및 보완</p>
                <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap">{seriesPlan.risks}</p>
              </div>
            )}
          </div>
        )}

        {episodes.length > 0 && (
          <button
            type="button"
            onClick={onAddEpisode}
            className="flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
          >
            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            회차 추가
          </button>
        )}
      </div>
    </div>
  );
}
