import type {
  Project, PlanningData, WorkType, Character, EpisodePlan, SeriesPlan, SeriesArc,
  SeriesProposal, SeriesSkeleton, FitVerdict, EpisodeOptionalField,
} from '@/types';
import { defaultPlanningData, defaultResearchData, defaultArchive, EPISODE_OPTIONAL_FIELDS } from '@/types';
import { PLANNING_FIRST, RESEARCH_FIRST, ARCHIVE_FIRST } from '@/lib/mock';
import { parseLooseJson } from '@/lib/json';

// 회차 구성 항목을 항상 EpisodePlan[] 로 정규화한다 (AI가 id 없이 줘도 보정).
export function normalizeEpisodes(input: unknown): EpisodePlan[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((e): EpisodePlan => {
      const o = (e ?? {}) as Partial<EpisodePlan> & {
        note?: string; range?: string; episode?: string; subtitle?: string; keyEvent?: string;
        locations?: string; cliffhanger?: string; difficultyNote?: string;
      };
      // AI가 장소를 배열로 줄 수도 있어 문자열로 합쳐 받는다
      const asText = (v: unknown): string =>
        Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).join(', ') : String(v ?? '').trim();
      return {
        id: o.id ?? crypto.randomUUID(),
        ...(typeof o.arcIndex === 'number' ? { arcIndex: o.arcIndex } : {}),
        number: String(o.number ?? o.episode ?? '').trim(),
        title: (o.title ?? o.subtitle ?? '').trim(),
        sourceRange: (o.sourceRange ?? o.range ?? '').trim(),
        summary: (o.summary ?? o.keyEvent ?? '').trim(),
        keyLocations: asText(o.keyLocations ?? o.locations),
        hook: (o.hook ?? o.cliffhanger ?? '').trim(),
        adaptationNote: (o.adaptationNote ?? o.note ?? '').trim(),
        productionNote: (o.productionNote ?? o.difficultyNote ?? '').trim(),
      };
    })
    .filter((e) => e.number || e.title || e.sourceRange || e.summary
      || e.keyLocations || e.hook || e.adaptationNote || e.productionNote);
}

// 선택 항목 목록을 정규화한다. 모르는 값은 버리고 정의된 순서대로 되돌린다.
// 배열이 아니면(구버전 프로젝트) undefined — 호출하는 쪽이 기본값을 쓰게 한다.
export function normalizeEpisodeFields(input: unknown): EpisodeOptionalField[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return EPISODE_OPTIONAL_FIELDS.map((f) => f.key).filter((k) => input.includes(k));
}

// 아크 구조를 정규화한다 (AI가 id 없이 줘도 보정).
export function normalizeArcs(input: unknown): SeriesArc[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((a): SeriesArc => {
      const o = (a ?? {}) as Partial<SeriesArc> & { episodes?: string; range?: string };
      return {
        id: o.id ?? crypto.randomUUID(),
        name: (o.name ?? '').trim(),
        episodeRange: String(o.episodeRange ?? o.episodes ?? o.range ?? '').trim(),
        conflict: (o.conflict ?? '').trim(),
        goal: (o.goal ?? '').trim(),
      };
    })
    .filter((a) => a.name || a.episodeRange || a.conflict || a.goal);
}

export function normalizeSeriesPlan(input: unknown): SeriesPlan {
  const o = (input ?? {}) as Partial<SeriesPlan> & {
    episodes?: unknown; arcs?: unknown; fields?: unknown; appliedProposal?: unknown; proposals?: unknown;
  };
  const episodes = normalizeEpisodes(o.episodes ?? input);
  const arcs = normalizeArcs(o.arcs);
  const applied = normalizeSeriesProposals(o.appliedProposal ? [o.appliedProposal] : []);
  // 비교표로 다시 그릴 A~C 목록. id를 그대로 살려야 "고른 안" 표시가 라벨이 아니라 id로 맞는다.
  const proposals = normalizeSeriesProposals(o.proposals);
  return {
    episodes,
    fields: normalizeEpisodeFields(o.fields),
    arcs: arcs.length > 0 ? arcs : undefined,
    proposals: proposals.length > 0 ? proposals : undefined,
    appliedProposal: applied[0],
    overview: (o.overview ?? '').trim() || undefined,
    infoReveal: (o.infoReveal ?? '').trim() || undefined,
    risks: (o.risks ?? '').trim() || undefined,
    appliedLabel: (o.appliedLabel ?? '').trim() || undefined,
    appliedTitle: (o.appliedTitle ?? '').trim() || undefined,
    runtimeBasis: (o.runtimeBasis ?? '').trim() || undefined,
    seasonEnding: (o.seasonEnding ?? '').trim() || undefined,
  };
}

// 라벨이 없거나 이상하면 순서대로 A·B·C를 매긴다
function labelAt(raw: unknown, i: number): 'A' | 'B' | 'C' {
  const abc = ['A', 'B', 'C'] as const;
  return abc.includes(raw as 'A') ? (raw as 'A' | 'B' | 'C') : abc[Math.min(i, 2)];
}

// 시즌 뼈대안 3개를 정규화한다.
export function normalizeSkeletons(input: unknown): SeriesSkeleton[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, 3)
    .map((s, i): SeriesSkeleton => {
      const o = (s ?? {}) as Partial<SeriesSkeleton> & { strategy?: string; summary?: string };
      const label = labelAt(o.label, i);
      return {
        id: o.id ?? crypto.randomUUID(),
        label,
        title: (o.title ?? '').trim() || `${label}안`,
        approach: (o.approach ?? o.strategy ?? '').trim(),
        overview: (o.overview ?? o.summary ?? '').trim(),
        arcs: normalizeArcs(o.arcs),
      };
    })
    .filter((s) => s.arcs.length > 0);
}

export function extractSkeletonsFromText(text: string): SeriesSkeleton[] {
  for (const c of jsonCandidates(text, 'skeletons')) {
    const parsed = parseLooseJson(c);
    if (parsed === null) continue;
    const list = Array.isArray(parsed) ? parsed : (parsed as { skeletons?: unknown })?.skeletons;
    const ss = normalizeSkeletons(list);
    if (ss.length > 0) return ss;
  }
  return [];
}

const FIT_VERDICTS: FitVerdict[] = ['여유', '적정', '과밀', '부족'];

// A/B/C 구성 방향안을 정규화한다 (라벨 누락 시 순서대로 A·B·C 부여).
export function normalizeSeriesProposals(input: unknown): SeriesProposal[] {
  if (!Array.isArray(input)) return [];
  const asList = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean)
      : String(v ?? '').split(/\n|·|;/).map((s) => s.trim()).filter(Boolean);
  return input
    .slice(0, 3)
    .map((p, i): SeriesProposal => {
      const o = (p ?? {}) as Partial<SeriesProposal> & { strategy?: string; ending?: string };
      const label = (['A', 'B', 'C'] as const).includes(o.label as 'A') ? (o.label as 'A' | 'B' | 'C') : (['A', 'B', 'C'] as const)[i];
      const verdict = FIT_VERDICTS.find((v) => v === o.fitVerdict) ?? '적정';
      return {
        id: o.id ?? crypto.randomUUID(),
        label,
        title: (o.title ?? '').trim() || `${label}안`,
        approach: (o.approach ?? o.strategy ?? '').trim(),
        coverage: (o.coverage ?? '').trim(),
        runtimeBasis: (o.runtimeBasis ?? '').trim(),
        fitVerdict: verdict,
        seasonEnding: (o.seasonEnding ?? o.ending ?? '').trim(),
        pros: asList(o.pros),
        cons: asList(o.cons),
      };
    })
    .filter((p) => p.approach || p.coverage || p.seasonEnding);
}

// 모델 응답 텍스트에서 JSON 덩어리 후보를 뽑는다 (펜스 누락·형식 이탈 대비).
function jsonCandidates(text: string, key: string): string[] {
  const candidates: string[] = [];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1]);
  // 닫는 펜스가 없는 경우(응답이 잘림) — 여는 펜스 뒤 전체를 후보로
  const openFence = text.match(/```(?:json)?\s*([\s\S]*)$/i);
  if (openFence) candidates.push(openFence[1]);
  const obj = text.match(new RegExp(`\\{[\\s\\S]*?"${key}"[\\s\\S]*\\}`));
  if (obj) candidates.push(obj[0]);
  // 닫는 괄호까지 못 온 경우 — key가 등장하는 지점 앞의 '{'부터 끝까지
  const keyAt = text.indexOf(`"${key}"`);
  if (keyAt >= 0) {
    const start = text.lastIndexOf('{', keyAt);
    if (start >= 0) candidates.push(text.slice(start));
  }
  const arr = text.match(/\[\s*\{[\s\S]*\}\s*\]/);
  if (arr) candidates.push(arr[0]);
  return candidates;
}

// 모델 응답 텍스트에서 구성표 JSON(총평·아크·회차·정보공개·리스크)을 최대한 견고하게 뽑아낸다.
// (모델이 ```json 펜스를 안 쓰거나 형식이 어긋나 서버 파싱이 실패했을 때의 클라이언트 폴백)
export function extractSeriesPlanFromText(text: string): SeriesPlan {
  for (const c of jsonCandidates(text, 'episodes')) {
    const parsed = parseLooseJson(c);
    if (parsed === null) continue;
    const plan = normalizeSeriesPlan(parsed);
    if (plan.episodes.length > 0) return plan;
  }
  return { episodes: [] };
}

// 위와 같은 폴백을 A/B/C 구성안에도 적용한다.
export function extractProposalsFromText(text: string): SeriesProposal[] {
  for (const c of jsonCandidates(text, 'proposals')) {
    const parsed = parseLooseJson(c);
    if (parsed === null) continue;
    const list = Array.isArray(parsed) ? parsed : (parsed as { proposals?: unknown })?.proposals;
    const ps = normalizeSeriesProposals(list);
    if (ps.length > 0) return ps;
  }
  return [];
}

// 사람이 읽을 설명만 남기도록 코드펜스/JSON 덩어리를 제거한다 (필드명이 그대로 노출되지 않게).
// 응답이 출력 한도에 걸려 잘리면 닫는 펜스도 닫는 괄호도 없어서 기존 패턴으로는 안 잡힌다 —
// 서버가 가운데 JSON만 들어내고 여는 펜스와 꼬리 조각이 남는 경우까지 함께 처리한다.
export function stripJsonBlocks(text: string): string {
  let out = text
    .replace(/```[\s\S]*?```/g, '')                                    // 닫힌 코드펜스
    .replace(/```[\s\S]*$/g, '')                                       // 닫히지 않은 코드펜스 → 뒤 전체
    .replace(/\{[\s\S]*?"(?:episodes|proposals|skeletons|arcs)"[\s\S]*\}/g, '')  // 닫힌 JSON 객체
    .replace(/\[\s*\{[\s\S]*\}\s*\]/g, '');                            // 닫힌 JSON 배열

  // 남은 JSON 꼬리 조각: `"키":` 형태로 시작하는 줄부터는 설명글이 아니므로 통째로 버린다
  const frag = out.search(/(^|\n)\s*[,{[\]]*\s*"[A-Za-z][A-Za-z0-9_]*"\s*:/);
  if (frag >= 0) out = out.slice(0, frag);

  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// 한 줄을 "이름: 설명" 형태로 나눠 인물 항목 하나로 만든다 (구분 부호가 없으면 전체를 이름으로).
function splitCharLine(line: string): Character {
  const cleaned = line.replace(/^\s*[-•*·]\s*/, '').trim();
  const m = cleaned.match(/^(.+?)\s*[:：]\s*(.+)$/);
  if (m) return { id: crypto.randomUUID(), name: m[1].trim(), description: m[2].trim(), traits: '' };
  return { id: crypto.randomUUID(), name: cleaned, description: '', traits: '' };
}

// 임의 입력(문자열/객체)을 인물 한 명(Character)으로 정규화한다.
export function normalizeCharacter(input: unknown): Character {
  if (typeof input === 'string') {
    const c = splitCharLine(input);
    // 구분 부호 없는 단일 문자열이면 이름 대신 설명으로 두는 게 자연스러움(주인공 소개문 등)
    if (!c.description && c.name.length > 12) return { ...c, name: '', description: c.name };
    return c;
  }
  const o = (input ?? {}) as { id?: string; name?: string; description?: string; desc?: string; traits?: string; trait?: string };
  return {
    id: o.id ?? crypto.randomUUID(),
    name: (o.name ?? '').trim(),
    description: (o.description ?? o.desc ?? '').trim(),
    traits: (o.traits ?? o.trait ?? '').trim(),
  };
}

// 등장인물을 항상 Character[] 로 정규화한다.
// - 이미 항목 배열이면 id/필드를 보정
// - 구버전 단일 문자열(keyCharacters)이면 줄바꿈 기준으로 항목화
export function normalizeCharacters(input: unknown): Character[] {
  if (Array.isArray(input)) {
    return input
      .map((c): Character => (typeof c === 'string' ? splitCharLine(c) : normalizeCharacter(c)))
      .filter((c) => c.name || c.description || c.traits);
  }
  if (typeof input === 'string' && input.trim()) {
    return input
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map(splitCharLine)
      .filter((c) => c.name || c.description || c.traits);
  }
  return [];
}

// ── 구버전 데이터 마이그레이션 ─────────────────────────────────
// (현재는 호출되는 곳이 없음 — 구버전 JSON 구조 복구가 필요해질 때 사용)
export function migrateProject(raw: any): Project {
  const p = raw.planning ?? {};

  // workType: projectType 문자열 → WorkType enum
  let workType: WorkType = 'undecided';
  if (p.workType) {
    workType = p.workType;
  } else if (p.projectType) {
    const pt: string = p.projectType;
    if (pt.includes('시리즈') || pt.toLowerCase().includes('series')) workType = 'series';
    else if (pt.includes('장편') || pt.includes('극장') || pt.toLowerCase().includes('feature')) workType = 'feature';
    else if (pt.includes('오리지널') || pt.toLowerCase().includes('original')) workType = 'original';
    else if (pt.includes('각색') || pt.toLowerCase().includes('adaptation')) workType = 'adaptation';
  }

  // targetAudience: 구버전 target 문자열 또는 객체 → 단일 문자열
  let targetAudience = '';
  if (typeof p.targetAudience === 'string') {
    targetAudience = p.targetAudience;
  } else if (p.targetAudience && typeof p.targetAudience === 'object') {
    const parts = [p.targetAudience.age, p.targetAudience.preference, p.targetAudience.viewingContext].filter(Boolean);
    targetAudience = parts.join(', ');
  } else if (typeof p.target === 'string') {
    targetAudience = p.target;
  }

  const planning: PlanningData = {
    title:        p.title        ?? '',
    workType,
    genre:        p.genre        ?? '',
    tone:         p.tone         ?? '',
    logline:      p.logline      ?? '',
    theme:        p.theme        ?? '',
    planningIntent:       p.planningIntent       ?? '',
    differentiationPoint: p.differentiationPoint ?? '',
    synopsis:     p.synopsis     ?? '',
    visualStyle:  p.visualStyle  ?? p.style ?? '',
    targetAudience,
    episodeCount: p.episodeCount ?? '',
    runtime:      p.runtime      ?? '',
    protagonist:  normalizeCharacter(p.protagonist),
    characters:   normalizeCharacters(p.characters ?? p.keyCharacters),
  };

  return {
    id:           raw.id           ?? crypto.randomUUID(),
    title:        raw.title        ?? '새 프로젝트',
    createdAt:    raw.createdAt    ?? new Date().toISOString(),
    updatedAt:    raw.updatedAt    ?? new Date().toISOString(),
    sortOrder:    raw.sortOrder    ?? 0,
    selectedTab:  raw.selectedTab  ?? 'planning',
    planningMessages: raw.planningMessages ?? raw.messages ?? [{ role: 'assistant', content: PLANNING_FIRST }],
    planning,
    planningStatuses: raw.planningStatuses ?? {},
    researchMessages: raw.researchMessages ?? [{ role: 'assistant', content: RESEARCH_FIRST }],
    research:       raw.research       ?? { ...defaultResearchData },
    researchStatuses: raw.researchStatuses ?? {},
    researchMode:   raw.researchMode   ?? 'original',
    uploadedSources: raw.uploadedSources ?? [],
    pendingChanges: raw.pendingChanges  ?? [],
    archive:        raw.archive        ?? { volumes: [] },
    archiveMessages: raw.archiveMessages ?? [{ role: 'assistant', content: ARCHIVE_FIRST }],
    seriesPlan:     normalizeSeriesPlan(raw.seriesPlan),
  };
}

// ── 새 프로젝트 생성 ──────────────────────────────────────────
export function createProject(): Project {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), title: '새 프로젝트', createdAt: now, updatedAt: now,
    sortOrder: 0,
    selectedTab: 'research',
    planningMessages: [{ role: 'assistant', content: PLANNING_FIRST }],
    planning: { ...defaultPlanningData },
    planningStatuses: {},
    researchMessages: [{ role: 'assistant', content: RESEARCH_FIRST }],
    research: { ...defaultResearchData },
    researchStatuses: {},
    researchMode: 'original',
    uploadedSources: [],
    pendingChanges: [],
    archive: { ...defaultArchive, volumes: [] },
    archiveMessages: [{ role: 'assistant', content: ARCHIVE_FIRST }],
    seriesPlan: { episodes: [] },
  };
}

// ── 프로젝트 복제 ─────────────────────────────────────────────
// 기존 프로젝트를 깊은 복사해서 새 id·제목("… (사본)")·타임스탬프로 만든다.
export function duplicateProject(src: Project): Project {
  const now = new Date().toISOString();
  // 구조가 중첩된 객체·배열이라 JSON 깊은 복사로 원본과 참조를 완전히 끊는다
  const clone = JSON.parse(JSON.stringify(src)) as Project;
  return {
    ...clone,
    id: crypto.randomUUID(),
    title: `${src.title} (사본)`,
    createdAt: now,
    updatedAt: now,
    sortOrder: 0, // saveProject에서 맨 뒤 순서로 재배정됨
  };
}

// ── 사이드바 날짜 표기 (M/D HH:MM) ────────────────────────────
export function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
