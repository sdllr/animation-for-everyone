export type FieldStatus = 'confirmed' | 'inferred' | 'undecided' | 'suggested';
export type ProjectTab   = 'planning' | 'research' | 'archive' | 'series';
export type ResearchMode = 'original' | 'adaptation';

// ── 메시지 ──────────────────────────────────────────────────
export interface Message {
  role: 'user' | 'assistant';
  content: string;
  card?: MessageCard;
}

export type MessageCard =
  | { type: 'attachment';      source: UploadedSource }
  | { type: 'proposal';        proposals: Proposal[] }
  | { type: 'change-proposal'; change: PendingChange };

// ── 기획 데이터 ──────────────────────────────────────────────
export type WorkType = 'original' | 'adaptation' | 'series' | 'feature' | 'undecided';

// ── 등장인물 — 여러 명일 때 한 명씩 항목으로 관리 ─────────────────
// 주인공(protagonist)과 주요 등장인물 목록이 같은 구조를 공유한다.
export interface Character {
  id: string;
  name: string;        // 이름 / 역할 (예: 강태풍, 라이벌)
  description: string; // 설명 — 스토리상 역할·서사적 위치
  traits: string;      // 특징 — 성격·외형 등
}

// 빈 인물 한 명 (칸만 있는 새 카드)
export function emptyCharacter(): Character {
  return { id: crypto.randomUUID(), name: '', description: '', traits: '' };
}

export interface PlanningData {
  title: string;
  workType: WorkType;
  genre: string;
  tone: string;
  logline: string;
  theme: string;
  planningIntent: string;       // 기획 의도 — 왜 이 작품을 만드는가
  differentiationPoint: string; // 차별화 포인트 — 유사작 대비 이 기획만의 강점
  synopsis: string;
  visualStyle: string;
  targetAudience: string;
  episodeCount: string;
  runtime: string;
  protagonist: Character;    // 주인공 — 등장인물과 같은 이름/설명/특징 카드
  characters: Character[];   // 주요 등장인물 — 인물별 항목
}

export const defaultPlanningData: PlanningData = {
  title: '',
  workType: 'undecided',
  genre: '',
  tone: '',
  logline: '',
  theme: '',
  planningIntent: '',
  differentiationPoint: '',
  synopsis: '',
  visualStyle: '',
  targetAudience: '',
  episodeCount: '',
  runtime: '',
  protagonist: emptyCharacter(),
  characters: [],
};

export type PlanningStatuses = Record<string, FieldStatus | undefined>;

// ── 독자 감정 비율 (AI가 댓글·리뷰를 분석해 산출, 도넛 차트용) ──────────
export interface SentimentBreakdown {
  positive: number;  // 긍정 % (0~100)
  negative: number;  // 부정 %
  neutral: number;   // 중립 %
}

// ── 플랫폼별 지표 (조회수·평점) — 플랫폼마다 한 행 ─────────────────
export interface PlatformMetric {
  id: string;
  platform: string;  // 플랫폼명 (카카오페이지, 문피아 등)
  url: string;       // 작품 페이지 링크 (자동조사로 채워지거나 직접 입력)
  views: string;     // 조회수 (직접 확인한 수치)
  rating: string;    // 평점/별점
  comments: string;  // 이 플랫폼의 댓글·리뷰 (페이지에서 복사한 것)
}

// ── 경쟁작/레퍼런스 분석 — 작품마다 한 카드 ─────────────────────
export interface CompetitorWork {
  id: string;
  title: string;                          // 작품명
  reason: string;                         // 왜 유사한가 (리스트 생성 시 한 줄)
  addedBy: 'auto' | 'user';               // 자동 생성 / 직접 추가
  status: 'pending' | 'analyzing' | 'done' | 'error';  // 상세 분석 상태
  // ── 상세 분석 결과 (웹 검색 기반) ──
  summary: string;         // 한 줄 요약/포지션
  strengths: string;       // 장점 (이 작품이 잘한 것)
  cliches: string;         // 클리셰 (이 장르 반복 패턴 중 이 작품이 쓴 것)
  marketPosition: string;  // 시장 포지션 (타깃·플랫폼·성과 위치)
  avoid: string;           // 피해야 할 것 (받은 비판·한계)
  leverage: string;        // 활용 방안 (우리 기획에 가져올 점)
  differentiation: string; // 차별화 방안 (우리 작품이 다르게 갈 지점)
}

// ── 리서치 데이터 (원작 IP 분석 보고서 구조) ─────────────────────
export interface ResearchData {
  // 1. 작품 개요 — AI 분석 가능 (원작 텍스트 기반)
  originalTitle: string;        // 원작명
  overviewAuthor: string;       // 작가
  originalFormat: string;       // 원작 형식 (웹툰/웹소설 등)
  overviewGenreStatus: string;  // 장르 / 연재 상태
  overviewPlatforms: string;    // 유통 플랫폼
  overviewPremise: string;      // 핵심 설정
  // 2. 플랫폼 공식 지표 — 반드시 직접 확인한 수치만 (AI가 채우지 않음)
  platformMetrics: PlatformMetric[]; // 플랫폼별 조회수·평점 (플랫폼마다 한 행)
  metricsOfficial: string;      // (레거시) 이전 버전의 단일 텍스트 지표 — 하위호환용
  metricsInterpretation: string;// 지표 해석 (기획 관점)
  // 3. 독자 반응 분석 — 직접 수집한 리뷰/댓글 기반
  reactionPositive: string;     // 긍정 반응 키워드/요지
  reactionNegative: string;     // 부정 반응 키워드/요지
  sentiment: SentimentBreakdown | null; // AI가 산출한 긍정/부정/중립 비율 (없으면 null)
  // 4. 독자층 프로파일 — 관측 가능한 신호 기반 정성 해석
  audienceProfile: string;
  // 5. 작품 요소/평가/근거요지
  elementEvaluation: string;
  // 6. 애니메이션 각색 관점 시사점
  adaptationInsights: string;
  // 시장 리서치 (공통)
  similarWorks: string; genreTrends: string;
  differentiation: string; planningPoints: string;
  competitors: CompetitorWork[];  // 경쟁작/레퍼런스 작품별 분석 카드
  // 원작 콘텐츠 분석 (각색 작업용)
  fullPlot: string;
  episodeSummaries: string; mainCharacters: string; characterRelations: string;
  keyEvents: string;
  mustKeep: string; compressible: string; removable: string;
}

export const defaultResearchData: ResearchData = {
  originalTitle: '', overviewAuthor: '', originalFormat: '',
  overviewGenreStatus: '', overviewPlatforms: '', overviewPremise: '',
  platformMetrics: [], metricsOfficial: '', metricsInterpretation: '',
  reactionPositive: '', reactionNegative: '', sentiment: null,
  audienceProfile: '', elementEvaluation: '',
  adaptationInsights: '',
  similarWorks: '', genreTrends: '',
  differentiation: '', planningPoints: '',
  competitors: [],
  fullPlot: '', episodeSummaries: '',
  mainCharacters: '', characterRelations: '', keyEvents: '',
  mustKeep: '', compressible: '', removable: '',
};

export type ResearchStatuses = Partial<Record<keyof ResearchData, FieldStatus>>;

// ── 원작 아카이브 (권/화 단위 구조화 요약) ──────────────────────
// 12권처럼 분량이 큰 원작을 권 → 화 트리로 정리해 검색·발췌·열람에 쓴다.
export interface ArchiveChapter {
  id: string;
  number: string;    // 화 표기 (예: "1", "1화")
  title: string;
  summary: string;   // 화 요약
  characters: string; // 등장인물
  sceneTags: string;  // 핵심 장면 태그
}

export interface ArchiveVolume {
  id: string;
  number: string;    // 권 표기 (예: "1", "1권")
  title: string;
  summary: string;   // 권 전체 요약 (화별 요약과 별개로 이 권을 아우르는 요약)
  chapters: ArchiveChapter[];
}

export interface OriginalArchive {
  volumes: ArchiveVolume[];
}

export const defaultArchive: OriginalArchive = { volumes: [] };

// 원문 업로드 진행 기록. 탭을 옮기면 아카이브 패널이 언마운트되므로 페이지가 소유한다
// (패널 안에 두면 돌아왔을 때 진행 중이던 업로드가 사라진 것처럼 보인다).
export interface ArchiveUploadRecord {
  id: string;
  name: string;
  status: 'uploading' | 'done' | 'error';
}

// ── 시리즈 구성 (원작 사용 범위 → 회차 배분) ─────────────────────
// 목표 분량(회차 수·러닝타임)에 맞춰 원작의 어느 범위를 몇 화에 쓸지 배분한 구성안.
// 화별 구성표 한 행. 화·부제·원작 사용 범위·핵심 사건은 항상 채우고,
// 나머지 네 항목은 생성 전에 사용자가 넣을지 말지 고른다.
export interface EpisodePlan {
  id: string;
  arcIndex?: number;      // 소속 아크 (아크 단위로 생성하므로 생성 시점에 확정) — 구버전엔 없음
  number: string;         // 화 표기 (예: "1", "1화")
  title: string;          // 부제
  sourceRange: string;    // 원작 사용 범위 (예: "1~2권 (1~8화)") — 필수
  summary: string;        // 핵심 사건 — 필수
  keyLocations: string;   // 주요 장소 (배경 제작 물량 가늠용)
  hook: string;           // 훅·클리프행어 — 이 화 끝에서 다음 화를 보게 만드는 궁금증
  adaptationNote: string; // 각색 메모 (압축·생략·재배치·신설)
  productionNote: string; // 제작 난이도 메모 (신규 배경·대규모 액션·캐릭터 일관성 리스크)
}

// 생성 여부를 고를 수 있는 선택 항목. 필수 항목(원작 사용 범위·핵심 사건)은 여기 없다.
export type EpisodeOptionalField = 'keyLocations' | 'hook' | 'adaptationNote' | 'productionNote';

export const EPISODE_OPTIONAL_FIELDS: { key: EpisodeOptionalField; label: string; hint: string }[] = [
  { key: 'keyLocations',   label: '주요 장소',        hint: '반복 사용 가능한 배경 파악' },
  { key: 'hook',           label: '훅·클리프행어',    hint: '다음 화를 보게 만드는 궁금증' },
  { key: 'adaptationNote', label: '각색 메모',        hint: '취사선택·압축·재배치·신설' },
  { key: 'productionNote', label: '제작 난이도 메모', hint: 'AI 제작 관점 리스크' },
];

// 기본값 — 아무것도 고르지 않은 상태에서는 네 항목 모두 생성한다
export const DEFAULT_EPISODE_FIELDS: EpisodeOptionalField[] = EPISODE_OPTIONAL_FIELDS.map((f) => f.key);

// 분량 적합도 — 목표 러닝타임에 원작 범위가 들어가는지에 대한 판정
// 분량 적합도. '여유'와 '부족'을 나눠 둔다 — 원작이 조금 남아 오리지널로 늘리면 되는 상태와,
// 정리된 원작으로는 목표 회차를 아예 못 채우는 상태는 다음 행동이 완전히 다르다
// (전자는 구성으로 해결, 후자는 아카이브를 더 채우거나 목표 회차 수를 줄여야 함).
export type FitVerdict = '여유' | '적정' | '과밀' | '부족';

// A/B/C 구성 방향안 — 회차를 펼치기 전에 커버 범위·환산 근거·시즌 마무리를 먼저 비교한다.
export interface SeriesProposal {
  id: string;
  label: 'A' | 'B' | 'C';
  title: string;        // 안 이름 (예: "원작 완주형")
  approach: string;     // 한 줄 요약 — 이 안의 전략
  coverage: string;     // 커버 범위 (예: "원작 1~12권 전체", "1~4권")
  runtimeBasis: string; // 러닝타임 환산 근거 — 1화 N분에 원작 몇 화가 들어가는지 계산
  fitVerdict: FitVerdict; // 그 환산 결과 분량이 여유로운지 과밀한지
  seasonEnding: string; // 시즌을 어디서 어떻게 끝낼지 + 왜 그게 궁금증을 남기는지
  pros: string[];
  cons: string[];
}

// 아크(Arc) — 시즌을 2~4덩어리로 나눈 단위
export interface SeriesArc {
  id: string;
  name: string;         // 아크 이름
  episodeRange: string; // 담당 화수 (예: "1~4화")
  conflict: string;     // 핵심 갈등
  goal: string;         // 도달점
}

// 시즌 뼈대안 — 같은 구성 방향 안에서도 아크를 어떻게 끊느냐로 여러 갈래가 나온다.
export interface SeriesSkeleton {
  id: string;
  label: 'A' | 'B' | 'C';
  title: string;     // 뼈대 이름 (예: "3막 구조형")
  approach: string;  // 이 뼈대의 특징 한 줄
  overview: string;  // 구성 총평
  arcs: SeriesArc[];
}

export interface SeriesPlan {
  episodes: EpisodePlan[];
  fields?: EpisodeOptionalField[]; // 이 구성표에 넣기로 고른 선택 항목
  arcs?: SeriesArc[];   // 아크 구조
  // 받아본 A~C 방향안 전체. 하나를 고른 뒤에도, 새로고침한 뒤에도 비교표가 남아 있어야
  // "왜 이 안을 골랐는지"를 다시 볼 수 있으므로 프로젝트에 함께 저장한다.
  proposals?: SeriesProposal[];
  // 적용한 구성 방향 전체 — 아크를 개별로 다시 만들 때 프롬프트에 그대로 필요하다
  appliedProposal?: SeriesProposal;
  overview?: string;    // 구성 총평 — 로그라인·핵심 감정선·시즌 목표
  infoReveal?: string;  // 정보 공개 설계 — 핵심 정보를 몇 화에 어떻게 흘리는지
  risks?: string;       // 리스크 및 보완 — 장점/약점/리스크/보완 방향
  // 적용한 안의 근거 — 회차 목록만 보고도 "왜 이 배분인지" 남도록 함께 보관 (구버전 프로젝트엔 없음)
  appliedLabel?: string;
  appliedTitle?: string;
  runtimeBasis?: string;
  seasonEnding?: string;
}

export const defaultSeriesPlan: SeriesPlan = { episodes: [] };

// ── 첨부 자료 ─────────────────────────────────────────────────
export interface UploadedSource {
  id: string;
  type: 'file' | 'link' | 'text';
  name: string;
  uploadStatus: 'uploading' | 'done' | 'error';
  analysisStatus: 'pending' | 'analyzing' | 'done' | 'error';
  storagePath?: string; // Supabase Storage(research-sources 버킷) 안의 원본 파일 경로, type: 'file'만 해당
}

// ── A/B/C 제안 ────────────────────────────────────────────────
export interface Proposal {
  id: string;
  label: 'A' | 'B' | 'C';
  title: string;
  summary: string;
  pros: string[];
  cons: string[];
  differentiation: string;
  expectedTarget: string;
  productionDifficulty: '쉬움' | '보통' | '어려움';
  affectedFields: Partial<PlanningData>;
}

// ── 기획 변경 제안 ────────────────────────────────────────────
export interface PendingChange {
  id: string;
  fieldKey: keyof PlanningData;
  fieldLabel: string;
  current: string;
  suggested: string;
  reason: string;
}

// ── 프로젝트 ──────────────────────────────────────────────────
export interface Project {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  sortOrder: number;
  selectedTab: ProjectTab;
  // 기획 탭
  planningMessages: Message[];
  planning: PlanningData;
  planningStatuses: PlanningStatuses;
  // 리서치 탭
  researchMessages: Message[];
  research: ResearchData;
  researchStatuses: ResearchStatuses;
  researchMode: ResearchMode;
  uploadedSources: UploadedSource[];
  pendingChanges: PendingChange[];
  // 원작 아카이브 (권/화별 요약)
  archive: OriginalArchive;
  archiveMessages: Message[];  // 아카이브 탭 Q&A 대화 ("~한 장면 몇 화야?")
  // 시리즈 구성 (원작 사용 범위 → 회차 배분)
  seriesPlan: SeriesPlan;
}
