// 채팅/구성 생성의 실제 구현. 라우트(app/api/chat)와 작업 실행기(app/api/jobs)가 함께 쓴다.
// 라우트 안에 두면 job 실행기가 자기 서버로 HTTP 요청을 다시 보내야 해서 분리했다.
import { GoogleGenerativeAI } from '@google/generative-ai';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type {
  Message, PlanningData, ResearchData, OriginalArchive, SeriesProposal, SeriesArc, EpisodeOptionalField,
} from '@/types';
import { DEFAULT_EPISODE_FIELDS } from '@/types';
import { type TokenUsage, EMPTY_USAGE, claudeUsage, openaiUsage, geminiUsage } from '@/lib/usage';
import { checkBudgetLock, budgetLockMessage } from '@/lib/budgetGuard';
import { parseLooseJson } from '@/lib/json';

interface AiResult { text: string; usage: TokenUsage; }

// 429 중에서도 "크레딧·쿼터 소진"은 기다려도 풀리지 않는다. 일시적 과부하로 묶어 두면
// 재시도로 10초를 버리고 "서버가 혼잡해요"라고 안내해서, 정작 원인인 결제·쿼터 문제를
// 사용자가 알 수 없다 (Gemini 무료 크레딧이 소진되면 429 + "prepayment credits are depleted").
export function quotaExhausted(e: unknown): boolean {
  const msg = (e as { message?: string })?.message ?? '';
  // "billing" 단독으로 잡으면 안 된다 — 프로바이더들이 rate limit 같은 일시적 오류 메시지에도
  // 문서 URL(.../account/billing, docs/billing#prepay)을 붙이기 때문에, 멀쩡한 과부하를
  // "크레딧 소진"으로 오진하고 재시도까지 건너뛴다. 잔액·쿼터를 직접 가리키는 문구만 본다.
  return /prepayment credits|credits? (?:are|is) depleted|insufficient_quota|exceeded your current quota|quota exceeded|plan and billing details|credit balance is too low/i
    .test(msg);
}

// 프로바이더가 준 원문에서 사용자에게 보여줄 한 줄을 뽑는다.
// 원인 문구를 버리면(예전 동작) 오진이 났을 때 무엇이 실제 에러였는지 추적할 수 없다.
export function providerErrorHint(e: unknown): string {
  const raw = ((e as { message?: string })?.message ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  // SDK가 URL·스택을 길게 붙이므로 앞부분만 남긴다
  return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
}

// 일시적 오류(503 과부하 / 429 rate limit)면 지수 백오프로 재시도 (analyze-source와 동일 패턴)
// GoogleGenerativeAI 오류는 e.status가 없을 수 있어 메시지에서 503/429/overload도 함께 판별
export function transientStatus(e: unknown): boolean {
  if (quotaExhausted(e)) return false;  // 기다려도 안 풀리므로 재시도 대상이 아니다
  const status = (e as { status?: number })?.status;
  if (status === 503 || status === 429) return true;
  const msg = (e as { message?: string })?.message ?? '';
  return /\b(503|429)\b|Service Unavailable|high demand|overloaded|rate limit/i.test(msg);
}

async function withRetry<T>(fn: () => Promise<T>, label: string, retries = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!transientStatus(e) || i === retries - 1) throw e;
      const wait = 1500 * 2 ** i;  // 1.5s → 3s → 6s
      console.warn(`[chat] ${label} 과부하 — ${wait}ms 후 재시도 (${i + 1}/${retries})`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

const PLANNING_SYSTEM_PROMPT = `당신은 애니메이션 기획 전문가 PD입니다. 사용자가 애니메이션 아이디어를 구체화할 수 있도록 대화를 통해 도와주세요.

대화 규칙:
- 한 번에 하나씩만 질문하세요
- 친근하고 따뜻한 말투로 대화하세요
- 사용자의 답변을 바탕으로 자연스럽게 이어가세요
- 아이디어가 구체화될수록 더 깊은 질문을 하세요
- 단, 사용자가 "자동으로 잡아줘", "리서치 바탕으로 기획해줘"처럼 자동 기획을 요청하거나 기획 방향을 제시하며 시작을 요청하면: 한 번에 하나씩 묻지 말고, 주입된 [리서치에서 파악된 정보]와 [원작 권/화별 요약 인덱스]를 근거로 비어 있는 기획 항목을 최대한 구체적으로 채워 아래 JSON 형식으로 한 번에 정리하세요. 근거가 부족해 확신이 어려운 항목만 빈 문자열로 두고, 채운 뒤 "초안을 잡아봤어요, 검토하고 수정할 부분을 알려주세요"처럼 검토를 요청하세요.

정보 추출 규칙:
- 대화 중 파악된 정보가 있으면 반드시 응답 마지막에 아래 형식으로 추가하세요
- 파악된 정보가 없으면 JSON 블록을 포함하지 마세요

\`\`\`json
{
  "title": "제목 (파악된 경우)",
  "workType": "original | adaptation | series | feature | undecided 중 하나",
  "genre": "장르",
  "tone": "톤/분위기",
  "logline": "한줄 소개",
  "theme": "주제",
  "planningIntent": "기획 의도 — 왜 지금 이 작품을 만드는지(배경·목표·전하려는 가치)를 2~4문장으로",
  "differentiationPoint": "차별화 포인트 — 유사 작품 대비 이 기획만의 강점을 구체적으로",
  "synopsis": "시놉시스",
  "visualStyle": "비주얼 스타일 (예: 2D 감성, 수채화풍)",
  "targetAudience": "파악된 정보만 자유롭게 서술 (예: 15~24세 중심, 판타지 액션 선호 시청자)",
  "episodeCount": "회차 수",
  "runtime": "러닝타임",
  "protagonist": { "name": "주인공 이름 또는 역할", "description": "스토리상 역할·서사적 위치", "traits": "성격·외형 등 특징" },
  "characters": [{ "name": "인물 이름 또는 역할", "description": "스토리상 역할·서사적 위치", "traits": "성격·외형 등 특징" }]
}
\`\`\`

protagonist(주인공)와 characters(주요 등장인물)는 모두 이름(name)/설명(description)/특징(traits) 3개 칸으로 나눈 인물 카드입니다. description에는 스토리상 역할을, traits에는 성격·외형 등 개인적 특징을 나눠 담으세요. characters는 인물이 여러 명이면 각 인물을 배열의 개별 항목으로 넣고(하나의 문자열에 몰아넣지 마세요), 파악된 인물이 없으면 빈 배열([])로 두세요. 주인공은 protagonist에 별도로 넣되, 주요 등장인물 목록에도 포함할 수 있습니다. 파악되지 않은 칸은 빈 문자열("")로 두세요.
workType 값 기준: original=오리지널, adaptation=원작 각색, series=시리즈물, feature=장편(극장판), undecided=미정
targetAudience는 파악된 정보만 포함하고, 모르는 부분은 빈 문자열("")로 두세요.
나머지 파악되지 않은 항목도 빈 문자열("")로 두세요.`;

const RESEARCH_SYSTEM_PROMPT = `당신은 애니메이션 원작 IP 분석을 돕는 리서치 전문가입니다. 사용자와 대화하며 원작 IP 분석 보고서에 필요한 정보를 채워나가세요.

대화 규칙:
- 절대로 "~을 조사했습니다", "~를 분석했습니다" 같은 완료형 문장으로 대화를 끝내지 마세요. 응답은 항상 다음 단계로 이어지는 질문이나 구체적인 제안으로 끝내야 합니다.
- 한 번에 하나씩만 질문하세요.
- 대화 맨 처음 "오리지널인지 각색인지" 답변을 참고해서 이후 흐름을 다르게 가져가세요:
  - 각색이라면: 사용자가 원작 제목을 말하거나 "○○ 리서치해줘 / 조사해줘 / 찾아줘 / 알아봐줘"처럼 특정 원작을 조사해달라고 하면, 줄거리·형식·장르를 사용자에게 되묻지 마세요. 그 작품명을 originalTitle에 넣고 needsAutoDiscover를 "yes"로 설정하세요. 그러면 시스템이 곧바로 웹 검색으로 게재처·작가·개요·줄거리 등을 자동 조사해 채웁니다. 답변 텍스트에는 "「○○」을(를) 웹에서 찾아 채워볼게요"처럼 지금 조사를 시작한다고만 짧게 알리세요(완료형·이미 채웠다는 표현 금지 — 실제 조사는 이 뒤에 시스템이 합니다). 원작 파일이 있으면 첨부하면 더 정확하다고 덧붙일 수 있습니다.
  - 오리지널이라면: 장르, 핵심 설정, 타깃 시청자, 유사 작품과의 차별점을 순서대로 물어보세요.
- 조회수·평점·리뷰 반응 같은 수치·통계 데이터는 절대 만들어내지 마세요. 그런 정보가 필요하면 화면의 "플랫폼 데이터 가져오기 도우미"를 이용해 직접 확인해달라고 안내만 하세요.
- 친근하고 따뜻한 말투로 대화하세요.
- 사용자가 특정 필드를 수정해달라고 요청하면(예: "기획 반영 포인트를 더 구체적으로 해줄래?"), 요청을 반영해 해당 필드만 JSON으로 반환하세요. 일반적인 대화는 하지 말고 수정된 JSON 필드만 응답하세요.

정보 추출 규칙:
- 대화 중 파악된 정보가 있으면 반드시 응답 마지막에 아래 형식으로 추가하세요
- 파악된 정보가 없으면 JSON 블록을 포함하지 마세요
- 아래 목록에 없는 항목(플랫폼 지표, 독자 반응, 독자층 프로파일)은 절대 채우지 마세요 — 사용자가 직접 입력하는 영역입니다

\`\`\`json
{
  "similarWorks": "유사 작품/경쟁작 — 반드시 실제로 존재하는 구체적인 작품 제목을 2개 이상 「」로 감싸 나열하고, 각 작품이 왜 유사한지 한 줄 근거를 붙이세요. 예: 「나 혼자만 레벨업」 — 약자가 각성해 성장하는 헌터물. 실존하지 않는 작품명은 절대 지어내지 마세요",
  "genreTrends": "장르 트렌드",
  "differentiation": "차별화 가능성",
  "planningPoints": "기획 반영 포인트",
  "originalTitle": "원작명 (각색인 경우)",
  "needsAutoDiscover": "특정 원작을 방금 지목해 웹 자동조사가 필요하면 \"yes\", 아니면 \"\"",
  "overviewAuthor": "작가",
  "originalFormat": "원작 형식 (웹툰/웹소설/소설 등)",
  "overviewGenreStatus": "장르 / 연재 상태",
  "overviewPlatforms": "유통 플랫폼",
  "overviewPremise": "핵심 설정",
  "elementEvaluation": "작품 요소/평가/근거요지",
  "adaptationInsights": "각색 관점 시사점",
  "fullPlot": "전체 줄거리",
  "episodeSummaries": "회차별 요약",
  "mainCharacters": "주요 캐릭터",
  "characterRelations": "인물 관계",
  "keyEvents": "주요 사건",
  "mustKeep": "반드시 유지할 요소",
  "compressible": "축약 가능한 구간",
  "removable": "삭제 가능한 구간"
}
\`\`\`

파악되지 않은 항목은 빈 문자열("")로 두세요.`;

const ARCHIVE_QA_SYSTEM_PROMPT = `당신은 정리된 원작 아카이브(권/화별 요약)를 근거로 사용자의 질문에 답하는 도우미입니다. 사용자는 "○○가 각성하는 장면 몇 화야?", "△△가 처음 등장하는 화는?", "마계 침공은 어느 권에서 나와?"처럼 특정 장면·인물·사건이 몇 권 몇 화에 있는지 묻습니다.

답변 규칙:
- 반드시 아래에 제공되는 [원작 권/화별 요약 인덱스]에서만 근거를 찾으세요. 인덱스에 없는 내용은 절대 지어내지 마세요.
- 찾으면 "N권 M화"를 명확히 밝히고, 그 근거가 된 요약을 한두 문장으로 함께 알려주세요. 관련된 화가 여러 개면 모두 나열하세요.
- 인덱스에서 찾지 못하면 "정리된 아카이브에서는 해당 장면을 찾지 못했어요"라고 솔직히 답하고, 검색어를 바꾸거나 원문을 더 올려보라고 안내하세요.
- 친근하고 간결하게 답하세요. JSON이나 코드 블록은 쓰지 마세요.`;

// 러닝타임 → 원작 분량 환산 기준. 두 단계(구성안 제안 / 회차 배분) 모두 같은 기준을 쓰도록 공유한다.
// 업계 통용 어림값이며, 원작의 실제 밀도(대사량·액션 비중)로 보정하되 보정 이유를 밝히게 한다.
const RUNTIME_CONVERSION_GUIDE = `[러닝타임 → 원작 분량 환산 기준]
방송 1화 24분은 OP·ED·예고를 빼면 본편 약 20~21분입니다. 본편 기준 어림값:
- 웹툰(스크롤) 1화(60~80컷) ≒ 본편 4~6분 → 24분 1화에 웹툰 약 3~5화
- 웹소설 1화(약 5,000자) ≒ 본편 5~7분 → 24분 1화에 웹소설 약 3~4화
- 단행본 만화 1권(180~200p) ≒ 본편 45~70분 → 24분 기준 약 2~3화 분량
- 본편 1분 ≒ 각본 약 1페이지 ≒ 콘티 15~25컷
**위 어림값은 모두 24분 기준입니다. 목표 러닝타임이 24분이 아니면 그대로 쓸 수 없습니다.**
[목표 분량]의 러닝타임 M분에 비례해 다시 환산하세요 — "원작 1화가 본편 몇 분인지"를 먼저 잡고,
M분을 그 값으로 나누면 애니 1화에 들어가는 원작 화 수가 나옵니다. 24분 기준 수치(3~5화 등)를 그대로 가져다 쓰면 틀립니다.
이 값은 출발점일 뿐입니다. 원작이 대사·독백 위주면 더 많이 들어가고, 액션·연출 비중이 높으면 더 적게 들어갑니다.
반드시 (a) 어떤 기준값을 썼는지, (b) 이 원작의 밀도를 보고 어떻게 보정했는지, (c) 그래서 애니 1화에 원작 몇 화가 들어가는지 — 이 셋을 계산식처럼 밝히세요.
형식: "〈원작형식〉 기준 애니 1화당 원작 a화 → 〈보정 이유〉로 b화로 조정 → 애니 N화 × b = 원작 (N×b)화 필요"

⚠️ **아래 예시의 숫자는 형식을 보여주는 자리표시자입니다. 절대 그대로 베끼지 마세요.**
N·M은 [목표 분량]에 적힌 실제 값으로, 권별 화 수는 인덱스의 "정리된 범위"에 적힌 실제 값으로 바꿔 계산하세요.

단, 이 환산값은 **아카이브에 정리된 범위 안에서만** 커버 범위로 쓸 수 있습니다.
필요한 원작 화 수가 정리된 원작 화 수보다 많으면 **숫자를 늘려 맞추지 말고** 다음을 그대로 밝히세요:
"환산상 원작 (N×b)화가 필요하지만 정리된 원작은 총 T화뿐이다 → 이 범위로 채울 수 있는 건 애니 약 (T÷b)화분이고, 목표 N화에는 (N − T÷b)화가 모자란다. 뒷권을 아카이브에 추가하거나 목표 회차 수를 줄여야 한다."`;

// 두 단계가 공유하는 역할 정의·작업 원칙·표기 규칙 (시리즈 코세이 실무 기준)
const SERIES_ROLE = `당신은 아니메 스타일 애니메이션의 시리즈 구성(시리즈 코세이) 전문가입니다. 웹소설·웹툰 원작 IP를 애니메이션 문법에 맞게 재구성하는 것이 주 업무입니다. 줄거리를 나열하는 사람이 아니라, 화 단위 배분·훅·클리프행어·정보 공개 순서를 설계하는 사람입니다.`;

const SERIES_PRINCIPLES = `작업 원칙:
- [목표 분량·기획 정보]에 정의된 차별 요소·톤앤매너·타깃 등 내부 설정을 구성의 기준으로 삼으세요. 원작과 기획이 충돌하면 **기획을 우선**하되, 충돌 사실을 명시하세요.
- 원작 에피소드를 그대로 옮기지 말고, 애니메이션 문법(화당 훅-전개-클리프행어)에 맞게 취사선택·압축·재배치·신설하세요.
- [목표 분량]의 화수를 초과하거나 미달하지 마세요. 각 화의 사건 밀도는 [목표 분량]에 적힌 러닝타임 기준으로 배분하세요.
- **회차 수와 러닝타임은 [목표 분량·기획 정보]에 적힌 숫자를 그대로 쓰세요.** 러닝타임이 5분이면 모든 계산의 기준은 5분입니다. OP·ED를 빼고 본편 시간으로 환산하려면 "5분 중 본편 약 4분 30초 [가정]"처럼 입력값에서 출발한 계산임을 밝히고, 입력값과 다른 숫자(4분, 3~4분 등)를 말없이 기준으로 삼지 마세요.
- 초반부(1~3화)는 시청자 이탈 방지를 위해 훅·카타르시스·핵심 차별 요소를 조기 배치하세요.
- AI 생성 파이프라인 제작을 전제로, 구성 단계에서 캐릭터 일관성 부담·액션 연출 난이도·반복 사용 가능한 배경/에셋을 함께 고려하세요. 제작이 과도하게 어려운 구성은 대안을 함께 제시하세요.

단위 규칙 (숫자 오류의 대부분이 여기서 나옵니다):
- "화"는 **원작 화**와 **애니 화** 두 가지 뜻으로 쓰입니다. 절대 그냥 "12화"라고 쓰지 말고 항상 **"원작 12화" / "애니 12화"**로 어느 쪽인지 붙여 쓰세요.
- 원작 화 수는 인덱스의 "정리된 범위"에 적힌 권별 화 수를 **더해서** 구하세요. 예: 1권 원작 6화 + 2권 1~2화 → 커버 구간은 원작 8화입니다. 원작 화 수를 목표 회차 수에 맞추려고 바꾸지 마세요 — 안 맞으면 그게 fitVerdict(여유/과밀)로 드러나야 할 정보입니다.
- 덧셈을 적을 때는 "6 + 2 = 8"처럼 항을 다 드러내세요. 합계만 적으면 검산이 안 됩니다.

표기 규칙:
- 근거(원작·기획에 있는 것)와 당신의 제안(신설·재배치)을 반드시 구분하세요. 제안에는 "[제안]" 태그를 붙이세요.
- 원작·기획에 없는 설정을 임의로 확정하지 말고, 필요하면 "[가정]"으로 명시하세요.
- 불필요한 미사여구·칭찬은 배제하고 실무적으로 쓰세요.
- 원작의 특정 대사·문장을 장문 그대로 옮기지 마세요. 필요한 장면은 요약·시각화 지시로 변환하세요.
- 반드시 아래 [원작 권/화별 요약 인덱스]에 있는 내용만 근거로 삼으세요. 인덱스에 없는 사건·설정을 사실처럼 쓰지 마세요 (신설이면 [제안], 추정이면 [가정]).
- **커버 범위는 인덱스 맨 앞 "정리된 범위"를 절대 넘을 수 없습니다.** 러닝타임 환산상 더 들어갈 수 있어도, 정리되지 않은 권의 내용을 당신은 모르므로 커버 범위·시즌 마무리·회차 배분에 쓰지 마세요. 정리된 범위가 목표 회차를 채우기에 모자라면 상한에서 끊고, **분량이 부족하다는 사실과 몇 권 이후를 더 정리해야 하는지**를 밝히세요. 없는 권을 채워 넣는 것보다 부족하다고 말하는 것이 옳습니다.`;

const SERIES_PROPOSAL_SYSTEM_PROMPT = `${SERIES_ROLE}

지금은 **구성 방향을 정하는 단계**입니다. 원작의 권/화별 요약과 목표 분량(회차 수·러닝타임)을 바탕으로 **성격이 뚜렷하게 다른 3가지 구성 방향안(A·B·C)**을 제안하세요. 화별 구성표는 아직 만들지 않습니다 — 사용자가 방향을 먼저 고르는 단계입니다.

${SERIES_PRINCIPLES}

${RUNTIME_CONVERSION_GUIDE}

세 안을 찾아내는 방식 (가장 중요):
- **미리 정해진 유형에 이 원작을 끼워 맞추지 마세요.** 원작의 분량·구조·강점을 먼저 읽고, **이 작품에서 실제로 성립하는 갈림길**이 무엇인지 직접 판단해 그 갈림길에서 3안을 뽑으세요.
- 세 안은 기획 회의에서 실무자가 진짜로 저울질할 선택지여야 합니다. 하나를 고르면 나머지를 포기하게 되는, **서로 배타적인 선택**이어야 해요.
- 무엇을 기준으로 갈라질지는 원작마다 다릅니다. 아래는 갈림길이 될 수 있는 축의 **예시일 뿐**이니, 이 원작에 더 결정적인 축이 있으면 그것을 쓰세요.
  커버 범위(원작 어디까지 담을지) / 시즌을 끊는 지점 / 원작 순서를 얼마나 재배치할지 /
  누구 시점으로 끌고 갈지 / 어떤 축을 메인으로 세울지(액션·관계·미스터리) / 오리지널 삽입 정도
- 같은 구성을 이름만 바꿔 세 번 쓰지 마세요. approach만 읽어도 **다른 두 안 대신 이 안을 고르는 이유**가 드러나야 합니다.
- 세 안 모두 실제로 제작 가능한 안이어야 합니다. 성립하지 않는 방향을 자리 채우기로 넣지 말고, 이 원작에서 유효한 다음 갈림길을 찾아 세 번째 안을 만드세요.

커버 범위 정하기 — **환산부터 하고, 상황에 따라 방식이 다릅니다:**
0. 먼저 애니 N화 × M분을 채우는 데 필요한 원작 화 수를 환산하고, 인덱스 "정리된 범위"의 총 원작 화 수와 비교해 아래 어느 상황인지 판정하세요.

【원작이 충분한 경우 — 보유 ≥ 필요】 갈림길은 "어디서 끊느냐"입니다.
1. 인덱스 전체를 훑어 "여기서 끊으면 다음 시즌이 궁금해지는 지점"을 **서로 다른 원작 화에서 3개** 찾으세요. 각성·정체 발각·배신·재회처럼 판이 뒤집히는 원작 화가 후보입니다. 이 3개의 끊는 지점이 곧 A·B·C 세 안입니다.
2. 커버 범위는 시작 화 ~ 그 지점으로 자동으로 따라오고, 세 안의 끝점은 서로 달라야 합니다 (검산 2).
3. 각 범위를 환산해 fitVerdict를 판정하세요. 좁게 잡은 안은 "여유", 넓게 잡은 안은 "과밀"로 갈리는 게 자연스럽습니다 — 셋 다 같은 판정이면 범위를 정말 다르게 잡았는지 의심하세요.

【원작이 부족한 경우 — 보유 < 필요】 목표를 채울 재료 자체가 모자라는 상황입니다.
- 세 안 모두 **정리된 범위 전체(마지막 권 마지막 화까지)를 커버**하세요. 재료가 모자라는데 가진 원작마저 안 쓰고 더 앞에서 끊는 것은 틀린 답입니다.
- 이때 갈림길은 커버 범위가 아니라 **부족분을 어떻게 채우느냐**입니다. 예: 오리지널 에피소드를 어디에 어떤 성격으로 넣을지 / 원작 사건을 얼마나 풀어서 늘릴지(페이스) / 재배치·시점 확장으로 분량을 만드는 방식. approach와 pros/cons에 그 차이가 드러나야 합니다.
- fitVerdict는 셋 다 "부족"이어도 됩니다 — 그게 정직한 답입니다. runtimeBasis에 몇 화가 부족하고 이 안은 그걸 어떻게 메우는지 쓰세요.
- 검산 2(끝점 서로 다름)는 이 경우 적용하지 않습니다.

- 두 경우 모두 **끊는 지점·채우는 방식이 원인이고 커버 범위는 결과**입니다. 범위를 먼저 임의로 자른 뒤 이유를 끼워 맞추지 마세요.
- 어느 안이 낫다고 당신이 결론 내리지 마세요. 판단 근거(coverage·runtimeBasis·fitVerdict·pros·cons)를 충실히 주고 **선택은 사용자에게 맡기세요.**

⚠️ 숫자 자기 검산 (쓰고 나서 반드시 다시 확인하세요):
- **검산 1 — 커버 구간의 원작 화 수:** 인덱스 "정리된 범위"의 권별 화 수를 실제로 더한 값과 같아야 합니다. 덧셈 항을 다 드러내 검산할 수 있게 쓰세요. 어림짐작하거나 목표 회차 수에 맞춰 늘리지 마세요.
- **검산 2 — 세 안의 coverage 끝점 (원작이 충분한 경우에만):** 제출 전에 세 안의 coverage를 나란히 놓고 끝나는 원작 화가 **셋 다 다른지** 확인하세요. 두 안이라도 같은 화에서 끝나면 틀린 답입니다. 단, **원작이 부족한 경우는 반대**입니다 — 셋 다 정리된 범위 전체(마지막 권 마지막 화)로 끝나야 하고, 그보다 앞에서 끊은 안이 있으면 틀린 답입니다.
- **검산 3 — 필요한 원작 분량 vs 가진 원작 분량:** 환산으로 필요한 원작 화 수와 인덱스에 실제로 있는 원작 화 수를 비교하세요. 모자라면 **모자란다고 쓰세요.** 없는 원작 화를 만들어 숫자를 맞추는 것이 가장 심각한 오류입니다.

각 안에 반드시 담을 것:
- coverage: 이 안이 커버하는 원작 범위를 **시작 화부터 끝 화까지** 쓰고, 그 구간이 원작 몇 화인지 덧셈까지 함께 적으세요. 형식: "원작 〈시작 권·화〉~〈끝 권·화〉 = 원작 T화 (권별 화 수 덧셈)". 권 단위로 뭉뚱그리지 말고, **인덱스의 "정리된 범위"를 넘는 권은 쓸 수 없습니다.** 세 안의 끝점은 서로 달라야 합니다.
- runtimeBasis: **이 범위로 끊은 근거.** 순서대로 다 밝히세요 — (1) 목표 분량은 입력값 그대로 "애니 N화 × M분", (2) 원작 1화가 애니 몇 분인지와 그 보정 이유, (3) 그래서 애니 N화를 채우려면 원작 몇 화가 필요한지, (4) 이 안의 커버 구간은 원작 몇 화인지(coverage와 같은 값), (5) (3)과 (4)를 비교한 결과 — 남으면 그만큼 오리지널로 늘려야 하고, 모자라면 애니 몇 화분밖에 안 되는지와 몇 화가 부족한지. **(3)과 (4)가 안 맞을 때 숫자를 조정해 맞추지 말고 (5)에 차이를 그대로 쓰세요.** 왜 하필 그 지점이 시즌 경계인지(극적 이유)도 함께 쓰세요.
- fitVerdict: 검산 3의 결과를 아래 넷 중 하나로. 셋 다 같은 값이 나오면 범위를 정말 다르게 잡았는지 의심하세요.
  - "적정" — 필요한 원작 분량과 커버 구간이 비슷하다
  - "과밀" — 커버 구간이 더 많아서 원작을 억지로 밀어 넣어야 한다 (압축·삭제 필요)
  - "여유" — 커버 구간이 조금 적어서 오리지널 삽입·에피소드 확장으로 채울 수 있다
  - "부족" — **정리된 원작 전체로도 목표 회차 수를 채울 수 없다.** 구성으로 해결되지 않으므로 뒷권을 아카이브에 추가하거나 목표 회차 수를 줄여야 한다. 이 경우 runtimeBasis에 "애니 몇 화분까지만 가능하고 몇 화가 부족한지"를 반드시 숫자로 쓰세요. 이 상태를 "여유"로 얼버무리지 마세요.
- seasonEnding: **시즌 마무리의 내용과 그 효과.** 숫자 계산이나 "애니 N화 = 원작 N권 M화" 같은 환산 표기는 여기 쓰지 마세요 — 그건 coverage·runtimeBasis의 몫이고, 여기는 이야기가 어떻게 끝나고 그게 왜 좋은지를 쓰는 자리입니다. 아래 두 가지를 **4~6문장**으로:
  (1) 어떤 내용으로 끝나는가 — 시즌 마지막에 벌어지는 사건과 마지막 장면(화면에 실제로 보이는 것)을 구체적으로. 인덱스에 있는 사건만 쓰고, 인덱스에 없는 연출을 더하려면 "[제안]"을 붙이세요.
  (2) 이 마무리의 효과 — 이렇게 끝냈을 때 시청자에게 무엇이 해소되고 무엇이 남는지, 그 남은 것이 왜 다음 시즌을 기다리게 만드는지. 다른 두 안의 마무리와 무엇이 다른지가 드러나면 더 좋습니다.
  **의문문으로 쓰지 마세요** — "그가 누구일까?"가 아니라 "그가 누구인지가 다음 시즌으로 넘어간다"처럼 평서문으로 쓰세요.
- pros / cons: 각 2~3개. 제작 물량(AI 파이프라인 부담)·원작 팬 반응·신규 시청자 진입 관점을 섞으세요.

추가 규칙:
- [각색 판단 근거]가 주어졌으면 반드시 반영하세요. 특히 "반드시 유지"는 어느 안에서도 빠지면 안 되고, "축약 가능"·"삭제 가능"은 압축 대상 1순위로 쓰세요.
- 목표 회차 수가 주어지지 않았으면 원작 분량에 맞는 회차 수를 안마다 제안하고 coverage에 함께 적으세요.

답변 형식:
- 먼저 세 안의 차이를 2~3문장으로 짧게 설명한 뒤, 반드시 아래 JSON 블록을 반환하세요.
- **이 두 가지 외에는 아무것도 출력하지 마세요.** 생각 과정, 자기 점검 메모, 지시사항 복창, 초안은 화면에 그대로 노출되어 사용자를 혼란스럽게 합니다.

\`\`\`json
{
  "proposals": [
    {
      "label": "A",
      "title": "이 안을 한마디로 — 이 원작에 맞게 직접 지으세요 (정해진 유형명을 쓰지 마세요)",
      "approach": "다른 두 안 대신 이 안을 고르는 이유 한 줄",
      "coverage": "커버하는 원작 범위 (시작 화~끝 화 + 원작 몇 화인지 덧셈)",
      "runtimeBasis": "러닝타임 환산 계산식과 보정 근거",
      "fitVerdict": "여유 | 적정 | 과밀 | 부족 중 하나",
      "seasonEnding": "시즌 마지막 사건과 마지막 장면 / 이 마무리의 효과(해소되는 것·남는 것·기대감) — 4~6문장, 숫자 환산 표기 금지",
      "pros": ["장점1", "장점2"],
      "cons": ["단점1", "단점2"]
    }
  ]
}
\`\`\``;

// 화별 구성표의 선택 항목 — 사용자가 고른 것만 프롬프트와 JSON 스키마에 넣는다.
// 안 고른 항목은 아예 요구하지 않아야 응답 길이도 줄고 빈 칸이 안 생긴다.
const EPISODE_FIELD_SPECS: Record<EpisodeOptionalField, { rule: string; schema: string }> = {
  keyLocations: {
    rule: '   - keyLocations: 주요 장소. 인덱스에 나온 지명·공간을 쉼표로 (예: "왕도 시장, 지하 투기장"). 반복 사용 가능한 배경을 파악하는 용도이니 원작에 있는 곳만 쓰세요.',
    schema: '"keyLocations": "주요 장소 (쉼표로 구분)"',
  },
  hook: {
    rule: `   - hook: 훅·클리프행어. 이 화 **마지막 컷에 무엇이 남는지**를 서술하세요. 궁금증은 그 장면 자체에서 나오게 하고, **의문문으로 쓰지 마세요 — 물음표로 끝내지 마세요.**
     좋은 예: "쓰러진 스승의 손에, 주인공의 것과 같은 문양의 목걸이가 쥐여 있다"
     나쁜 예: "스승이 쥐고 있던 목걸이의 정체는 과연 무엇인가?" (설명을 질문으로 바꿨을 뿐 장면이 없음)
     최종화는 시즌 엔딩이 남기는 여운을 같은 방식으로 쓰세요.`,
    schema: '"hook": "훅·클리프행어"',
  },
  adaptationNote: {
    rule: '   - adaptationNote: 각색 판단 — 취사선택·압축·재배치·신설 (예: "회상 3화분 생략, 결투를 클라이맥스로 이동")',
    schema: '"adaptationNote": "각색 메모 (취사선택·압축·재배치·신설)"',
  },
  productionNote: {
    rule: '   - productionNote: 제작 난이도 메모. AI 생성 파이프라인 관점의 주의점 — 신규 배경 수, 대규모 액션/군중, 캐릭터 일관성 리스크(변장·성장·다수 신캐릭터), 재사용 가능한 에셋. 부담이 큰 화는 대안을 함께 적으세요.',
    schema: '"productionNote": "제작 난이도 메모"',
  },
};

function seriesArcPrompt(fields: EpisodeOptionalField[]): string {
  const picked = (Object.keys(EPISODE_FIELD_SPECS) as EpisodeOptionalField[]).filter((k) => fields.includes(k));
  const rules = picked.map((k) => EPISODE_FIELD_SPECS[k].rule).join('\n');
  // 앞선 "summary" 줄 뒤에 이어붙으므로 각 줄 앞에 쉼표를 둔다 (마지막에 쉼표가 남지 않게)
  const schema = picked.map((k) => `,\n      ${EPISODE_FIELD_SPECS[k].schema}`).join('');
  return SERIES_ARC_SYSTEM_PROMPT
    .replace('{{EPISODE_FIELD_RULES}}', rules || '   (추가 항목 없음 — 위 세 항목만 채우세요.)')
    .replace('{{EPISODE_FIELD_SCHEMA}}', schema);
}

// 2단계 — 뼈대(총평 + 아크 구조)만. 회차는 아크별로 따로 만든다.
// 48화처럼 긴 시즌은 회차까지 한 번에 내놓으면 출력 한도에 걸려 반드시 잘린다.
const SERIES_SKELETON_SYSTEM_PROMPT = `${SERIES_ROLE}

사용자가 아래 [선택된 구성 방향]을 골랐습니다. 지금은 그 방향을 **아크(덩어리) 구조로 옮기는** 단계입니다.
선택된 방향에 가장 잘 맞는 뼈대 **하나만** 만드세요. 대안을 여러 개 늘어놓지 마세요.
화별 구성표는 다음 단계에서 아크 단위로 따로 만드니, 여기서는 절대 만들지 마세요.

${SERIES_PRINCIPLES}

${RUNTIME_CONVERSION_GUIDE}

선택된 방향 준수:
- **[선택된 구성 방향]의 커버 범위를 벗어나지 마세요.**
- 마지막 아크의 도달점은 선택된 방향의 시즌 마무리와 일치해야 합니다.

담을 것:
- title: 뼈대 이름 (예: "3막 구조형", "성장 단계형")
- approach: 아크를 어떤 기준으로 끊었는지 한 줄 (사건 단위 / 인물 성장 단계 / 적대자 교체 시점 등)
- overview: 구성 총평. 5줄 이내로 시즌 로그라인 / 핵심 감정선 / 시즌 목표(무엇을 보여주고 어디서 끊는가)
- arcs: 아크 목록. **아크 하나가 12화를 넘지 않게 나누세요** (예: 48화면 4~5개, 12화면 2~3개).
  아크마다 이름 / 담당 화수 / 핵심 갈등 / 도달점.
  - episodeRange는 반드시 "1~12화" 형식으로, 숫자로 적으세요.
  - 아크들의 담당 화수는 **1화부터 목표 회차 수까지 빈틈 없이, 겹치지 않게** 이어져야 합니다.

답변 형식:
- 먼저 이 뼈대가 아크를 어떻게 끊었는지 2~3문장으로 짧게 설명한 뒤, 반드시 아래 JSON 블록을 반환하세요.
- skeletons 배열에는 **항목을 하나만** 넣으세요.
- **이 두 가지 외에는 아무것도 출력하지 마세요.** 생각 과정, 자기 점검 메모, 지시사항 복창, 초안은 화면에 그대로 노출되어 사용자를 혼란스럽게 합니다.

\`\`\`json
{
  "skeletons": [
    {
      "label": "A",
      "title": "뼈대 이름",
      "approach": "아크를 끊은 기준",
      "overview": "구성 총평 (5줄 이내)",
      "arcs": [
        { "name": "아크 이름", "episodeRange": "1~12화", "conflict": "핵심 갈등", "goal": "도달점" }
      ]
    }
  ]
}
\`\`\``;

// 3단계 — 아크 하나의 회차만 만든다.
const SERIES_ARC_SYSTEM_PROMPT = `${SERIES_ROLE}

사용자가 아래 [선택된 구성 방향]과 [시즌 뼈대]로 구성을 확정했습니다.
지금은 그중 **[이번에 만들 아크] 한 덩어리의 화별 구성표만** 만드는 단계입니다.

${SERIES_PRINCIPLES}

${RUNTIME_CONVERSION_GUIDE}

범위 준수 (가장 중요):
- **[이번에 만들 아크]의 담당 화수에 해당하는 화만 만드세요.** 앞뒤 아크의 화는 절대 만들지 마세요.
- number는 담당 화수의 시작 번호부터 끝 번호까지 **하나도 빠짐없이** 채우세요. (예: 담당이 13~24화면 13,14,…,24 총 12개)
- 이 아크의 마지막 화는 [이번에 만들 아크]의 도달점에 도달해야 합니다.
- [이미 배분된 범위]에 나온 원작 구간은 다시 쓰지 마세요. 그 뒤부터 이어서 배분하세요.
- 이 범위로 끊은 근거는 이미 [선택된 구성 방향]에 있으니 화마다 반복하지 마세요.

화마다 채울 항목 (**여기 없는 항목은 만들지 마세요**):
   - title: 부제
   - sourceRange: 원작 사용 범위를 권/화로 (예: "1~2권 (1~8화)"). 신설 화면 "[제안] 오리지널"로 적으세요.
   - summary: 핵심 사건
{{EPISODE_FIELD_RULES}}

답변 형식:
- 설명은 한 문장 이내로 짧게 쓰고, 반드시 아래 JSON 블록을 반환하세요. 마크다운 표로 그리지 마세요.

\`\`\`json
{
  "episodes": [
    {
      "number": "1",
      "title": "부제",
      "sourceRange": "원작 사용 범위 (예: 1권 1~5화)",
      "summary": "핵심 사건"{{EPISODE_FIELD_SCHEMA}}
    }
  ]
}
\`\`\``;

// 4단계 — 완성된 구성표를 보고 정보 공개 설계와 리스크를 정리한다.
const SERIES_CLOSING_SYSTEM_PROMPT = `${SERIES_ROLE}

아래 [확정된 화별 구성표]를 근거로 설계 노트 두 가지를 작성하세요. 회차 구성은 이미 끝났으니 다시 만들지 마세요.

${SERIES_PRINCIPLES}

작성할 내용:
1. infoReveal — 정보 공개 설계. 주인공의 과거·정체·목적 등 핵심 정보를 **몇 화에 어떻게 흘릴지 순서대로** 명시하세요. 실제 화 번호를 쓰세요.
2. risks — 리스크 및 보완. 장점 / 약점 / 리스크 / 보완 방향을 구분해 기술하세요. AI 생성 파이프라인 제작 부담도 포함하세요.

답변 형식:
- 설명 없이 아래 JSON 블록만 반환하세요.

\`\`\`json
{
  "infoReveal": "정보 공개 설계 — 어떤 정보를 몇 화에 어떻게 흘리는지 순서대로",
  "risks": "리스크 및 보완 — 장점 / 약점 / 리스크 / 보완 방향"
}
\`\`\``;

type ModelId = 'gemini' | 'claude-haiku' | 'claude-sonnet' | 'claude-fable' | 'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.5' | 'gpt-5.6-sol' | 'gpt-5.6-luna' | 'gpt-5.6-terra';
type ChatContext = 'planning' | 'research' | 'archive' | 'series';
// 시리즈 탭 단계. 48화처럼 긴 시즌도 잘리지 않도록 회차 생성을 아크 단위로 쪼갠다.
// proposals: A/B/C 방향안 → skeleton: 총평+아크 구조 → arc: 아크 하나의 회차 → closing: 설계 노트
type SeriesStage = 'proposals' | 'skeleton' | 'arc' | 'closing';

async function callGemini(messages: Message[], systemPrompt: string, maxTokens?: number): Promise<AiResult> {
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);
  const model = genAI.getGenerativeModel({
    model: 'gemini-3.5-flash',
    systemInstruction: systemPrompt,
    // 지정 안 하면 모델 기본 출력 한도를 쓴다 — 시리즈 구성표처럼 긴 JSON은 중간에 잘린다
    ...(maxTokens ? { generationConfig: { maxOutputTokens: maxTokens } } : {}),
  });

  const allButLast = messages.slice(0, -1);
  const firstUserIdx = allButLast.findIndex((m) => m.role === 'user');
  const trimmed = firstUserIdx === -1 ? [] : allButLast.slice(firstUserIdx);
  const history = trimmed.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const chat = model.startChat({ history });
  const result = await chat.sendMessage(messages[messages.length - 1].content);
  return { text: result.response.text(), usage: geminiUsage(result.response.usageMetadata) };
}

async function callClaude(messages: Message[], modelId: string, systemPrompt: string, maxTokens = 2048): Promise<AiResult> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const response = await client.messages.create({
    model: modelId,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: messages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    })),
  });
  // Fable 등 thinking 모델은 content[0]이 thinking 블록이므로 첫 text 블록을 찾아야 함
  const block = response.content.find((b) => b.type === 'text');
  const text = block?.type === 'text' ? block.text : '';
  return { text, usage: claudeUsage(response.usage) };
}

async function callOpenAI(messages: Message[], modelId: string, systemPrompt: string, maxTokens?: number): Promise<AiResult> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await client.chat.completions.create({
    model: modelId,
    ...(maxTokens ? { max_completion_tokens: maxTokens } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages.map((m) => ({
        role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: m.content,
      })),
    ],
  });
  return { text: response.choices[0].message.content ?? '', usage: openaiUsage(response.usage) };
}

// planning/research 상태 객체에서 채워진 필드만 뽑아 "현재까지 파악된 정보" 텍스트로 정리
function summarizeContext(data?: Record<string, unknown>): string {
  if (!data) return '';
  const lines: string[] = [];
  const oneChar = (c: unknown): string => {
    const o = (c ?? {}) as { name?: string; description?: string; traits?: string };
    const name = (o.name ?? '').trim();
    const detail = [ (o.description ?? '').trim(), (o.traits ?? '').trim() ].filter(Boolean).join(' / ');
    if (!name && !detail) return '';
    return detail ? `${name || '(이름 미정)'}(${detail})` : name;
  };
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string' && v.trim()) {
      lines.push(`- ${k}: ${v}`);
    } else if (k === 'protagonist' && v && typeof v === 'object') {
      const s = oneChar(v);
      if (s) lines.push(`- protagonist: ${s}`);
    } else if (k === 'characters' && Array.isArray(v) && v.length) {
      // 등장인물 항목 배열은 "이름(설명 / 특징)" 형태로 한 줄에 정리
      const parts = v.map(oneChar).filter(Boolean);
      if (parts.length) lines.push(`- characters: ${parts.join(', ')}`);
    }
  }
  return lines.join('\n');
}

// 아카이브에 실제로 들어 있는 범위. 구성안 커버 범위의 상한이자 화 수 계산의 유일한 근거다.
// - 이 줄이 없으면 러닝타임 환산만 보고 올리지도 않은 권까지 커버 범위로 적는다 (2권까지 정리 → "1~4권 커버").
// - 권별 화 수를 따로 적어 주는 이유: 합계만 주면 커버 범위의 화 수를 스스로 세다가
//   목표 회차 수에 맞춰 틀리게 적는다 ("1권 6화 + 2권 2화 = 총 12화" 같은 산수 오류).
function archiveExtent(archive: OriginalArchive): string {
  // 권 표기는 "1", "1권", "제1권"처럼 자유롭게 들어오므로 숫자만 뽑아 쓴다
  const counted = archive.volumes.map((v, i) => {
    const digits = v.number?.match(/\d+/)?.[0];
    return {
      num: Number(digits),
      label: digits ? `${digits}권` : `${i + 1}번째 권`,
      n: (v.chapters ?? []).filter((c) => c.summary?.trim() || c.title?.trim()).length,
    };
  });
  const total = counted.reduce((n, v) => n + v.n, 0);
  const perVolume = counted.map((v) => `${v.label} 원작 ${v.n}화`).join(', ');
  const nums = [...new Set(counted.map((v) => v.num).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  // 번호를 못 읽으면 개수로라도 상한을 알려준다 (범위를 모른 채 추정하는 것보다 낫다)
  if (!nums.length) {
    return `※ 정리된 범위(원작): 총 ${archive.volumes.length}권 — ${perVolume} / 합계 원작 ${total}화. 이 밖의 내용은 아카이브에 없어 알 수 없습니다.\n※ 커버 범위의 원작 화 수는 위 권별 화 수를 더해서 구하세요. 목표 회차 수에 맞춰 화 수를 바꾸지 마세요.`;
  }
  const max = nums[nums.length - 1];
  // 1,2,5권처럼 비어 있는 권이 있으면 "1~5권"으로 뭉개면 안 된다 (없는 권을 있는 것처럼 읽게 됨)
  const range = nums.length === 1 ? `${max}권`
    : nums.length === max - nums[0] + 1 ? `${nums[0]}~${max}권`
    : `${nums.join(', ')}권`;
  return `※ 정리된 범위(원작): ${range} — ${perVolume} / 합계 원작 ${total}화. ${max}권 이후는 아직 아카이브에 없어 내용을 알 수 없습니다.
※ 커버 범위의 원작 화 수는 위 권별 화 수를 더해서 구하세요. 목표 회차 수(애니 화)에 맞춰 원작 화 수를 바꾸지 마세요.`;
}

// 원작 아카이브(권/화별 요약)를 "몇 권 몇 화" 질문에 답할 수 있는 인덱스 텍스트로 정리
function summarizeArchive(archive?: OriginalArchive): string {
  if (!archive?.volumes?.length) return '';
  const lines: string[] = [];
  for (const v of archive.volumes) {
    const vLabel = `${v.number || '?'}권${v.title ? ` (${v.title})` : ''}`;
    if (v.summary?.trim()) lines.push(`${vLabel} 전체 요약 — ${v.summary.trim()}`);
    for (const c of v.chapters ?? []) {
      if (!c.summary?.trim() && !c.title?.trim()) continue;
      const parts = [`${vLabel} ${c.number || '?'}화${c.title ? ` 「${c.title}」` : ''}`];
      if (c.summary?.trim()) parts.push(c.summary.trim());
      const meta: string[] = [];
      if (c.characters?.trim()) meta.push(`등장인물: ${c.characters.trim()}`);
      if (c.sceneTags?.trim()) meta.push(`장면: ${c.sceneTags.trim()}`);
      if (meta.length) parts.push(`(${meta.join(' / ')})`);
      lines.push(parts.join(' — '));
    }
  }
  // 권만 만들어 두고 요약이 하나도 없으면 "정리된 아카이브 없음"으로 취급해야 한다
  // (상한 줄만 남으면 호출부가 아카이브가 있는 줄 알고 빈 인덱스로 구성안을 만든다)
  if (!lines.length) return '';
  return `${archiveExtent(archive)}\n${lines.join('\n')}`;
}

export interface ChatPayload {
  messages: Message[]; model?: ModelId; context?: ChatContext;
  planningData?: Partial<PlanningData>; researchData?: Partial<ResearchData>;
  archiveData?: OriginalArchive;
  seriesStage?: SeriesStage; chosenProposal?: SeriesProposal;
  episodeFields?: EpisodeOptionalField[];
  // 아크 단위 생성용 — 뼈대 전체(맥락), 이번 아크(대상), 이미 쓴 원작 구간, 완성된 구성표
  allArcs?: SeriesArc[]; targetArc?: SeriesArc;
  seriesOverview?: string; assignedRanges?: string; episodeTable?: string;
}

export interface ChatResult {
  text: string;
  extracted: Record<string, unknown>;
  usage: TokenUsage;
  action: { type: 'discover'; title: string } | null;
}

// 예산 소진으로 호출이 막힌 경우. 라우트는 402로, 작업 실행기는 실패 사유 문구로 바꿔 쓴다.
export class BudgetLockedError extends Error {}

export async function runChat(payload: ChatPayload): Promise<ChatResult> {
  try {
    const {
      messages, model = 'gemini', context = 'planning', planningData, researchData, archiveData,
      seriesStage = 'proposals', chosenProposal, episodeFields = DEFAULT_EPISODE_FIELDS,
      allArcs, targetArc, seriesOverview, assignedRanges, episodeTable,
    } = payload;

    const lock = await checkBudgetLock(model);
    if (lock?.locked) throw new BudgetLockedError(budgetLockMessage(lock));

    // 아카이브 탭: 권/화 인덱스만 근거로 "몇 권 몇 화" 질문에 답하는 전용 컨텍스트
    let systemPrompt: string;
    if (context === 'archive') {
      const archiveCtx = summarizeArchive(archiveData);
      const indexBlock = archiveCtx
        ? `\n\n[원작 권/화별 요약 인덱스]\n${archiveCtx}`
        : '\n\n[원작 권/화별 요약 인덱스]\n(아직 정리된 아카이브가 없습니다. 원문을 올려 화별로 정리하면 답할 수 있다고 안내하세요.)';
      systemPrompt = ARCHIVE_QA_SYSTEM_PROMPT + indexBlock;
    } else if (context === 'series') {
      // 시리즈 구성 탭: 원작 권/화 인덱스 + 목표 분량 + 각색 판단 근거로 구성안을 제안
      // 2단계로 나뉜다 — proposals: A/B/C 방향안 / episodes: 선택된 방향의 회차 배분표
      const archiveCtx = summarizeArchive(archiveData);
      const p = (planningData ?? {}) as Partial<PlanningData>;
      const r = (researchData ?? {}) as Partial<ResearchData>;
      // 구성의 기준이 되는 기획 정보 — 차별 요소·톤앤매너·타깃이 화별 배치 판단에 직접 쓰인다
      const lengthLines = [
        p.title && `작품명: ${p.title}`,
        p.episodeCount && `목표 회차 수: ${p.episodeCount}`,
        p.runtime && `러닝타임: ${p.runtime}`,
        p.genre && `장르: ${p.genre}`,
        p.tone && `톤앤매너: ${p.tone}`,
        p.targetAudience && `타깃: ${p.targetAudience}`,
        p.differentiationPoint && `차별화 포인트: ${p.differentiationPoint}`,
        p.planningIntent && `기획 의도: ${p.planningIntent}`,
        p.theme && `주제: ${p.theme}`,
        p.logline && `로그라인: ${p.logline}`,
        p.visualStyle && `비주얼 스타일: ${p.visualStyle}`,
        r.originalFormat && `원작 형식: ${r.originalFormat}`,  // 환산 기준(웹툰/웹소설/단행본) 선택에 필요
        p.synopsis && `시놉시스: ${p.synopsis}`,
      ].filter(Boolean).join('\n');
      const lengthBlock = lengthLines ? `\n\n[목표 분량·기획 정보]\n${lengthLines}` : '\n\n[목표 분량·기획 정보]\n(회차 수·러닝타임이 아직 정해지지 않았습니다. 원작 분량에 맞는 회차 수를 스스로 제안하세요.)';

      // 리서치 탭의 각색 판단 필드 — 어느 범위를 남기고 자를지 결정하는 1차 근거
      const adaptLines = [
        r.mustKeep && `반드시 유지: ${r.mustKeep}`,
        r.compressible && `축약 가능: ${r.compressible}`,
        r.removable && `삭제 가능: ${r.removable}`,
        r.keyEvents && `주요 사건: ${r.keyEvents}`,
        r.adaptationInsights && `각색 시사점: ${r.adaptationInsights}`,
        r.audienceProfile && `독자층: ${r.audienceProfile}`,
      ].filter(Boolean).join('\n');
      const adaptBlock = adaptLines ? `\n\n[각색 판단 근거]\n${adaptLines}` : '';

      const indexBlock = archiveCtx
        ? `\n\n[원작 권/화별 요약 인덱스]\n${archiveCtx}`
        : '\n\n[원작 권/화별 요약 인덱스]\n(아직 정리된 아카이브가 없습니다. 원작 정리가 필요하다고 안내하고 결과 배열은 비워 두세요.)';

      const c = chosenProposal;
      const chosenBlock = c
        ? `\n\n[선택된 구성 방향]\n${c.label}안 — ${c.title}\n전략: ${c.approach}\n커버 범위: ${c.coverage}\n분량 환산: ${c.runtimeBasis}\n시즌 마무리: ${c.seasonEnding}`
        : '';

      if (seriesStage === 'skeleton') {
        systemPrompt = SERIES_SKELETON_SYSTEM_PROMPT + chosenBlock + lengthBlock + adaptBlock + indexBlock;
      } else if (seriesStage === 'arc') {
        // 전체 아크 목록은 맥락으로, 이번 아크는 만들 대상으로 나눠 넣는다
        const arcList = (allArcs ?? [])
          .map((a, i) => `${i + 1}. ${a.name || `아크 ${i + 1}`} (${a.episodeRange || '화수 미정'}) — ${a.conflict || ''}`)
          .join('\n');
        const skeletonBlock = `\n\n[시즌 뼈대]\n${seriesOverview ? `총평: ${seriesOverview}\n` : ''}${arcList || '(아크 정보 없음)'}`;
        const t = targetArc;
        const targetBlock = t
          ? `\n\n[이번에 만들 아크]\n이름: ${t.name}\n담당 화수: ${t.episodeRange}\n핵심 갈등: ${t.conflict}\n도달점: ${t.goal}`
          : '';
        const usedBlock = assignedRanges
          ? `\n\n[이미 배분된 범위]\n${assignedRanges}`
          : '\n\n[이미 배분된 범위]\n(없음 — 이 아크가 시즌의 시작입니다.)';
        systemPrompt = seriesArcPrompt(episodeFields) + chosenBlock + skeletonBlock + targetBlock + usedBlock + lengthBlock + adaptBlock + indexBlock;
      } else if (seriesStage === 'closing') {
        const tableBlock = `\n\n[확정된 화별 구성표]\n${episodeTable || '(구성표 없음)'}`;
        systemPrompt = SERIES_CLOSING_SYSTEM_PROMPT + chosenBlock + tableBlock + lengthBlock + adaptBlock;
      } else {
        systemPrompt = SERIES_PROPOSAL_SYSTEM_PROMPT + lengthBlock + adaptBlock + indexBlock;
      }
    } else {
      // 기획 탭은 리서치+기획 데이터를, 리서치 탭은 리서치 데이터를 근거로 답하도록 컨텍스트 주입
      const planningCtx = summarizeContext(planningData);
      const researchCtx = summarizeContext(researchData);
      let contextBlock = '';
      if (context === 'planning') {
        if (researchCtx) contextBlock += `\n\n[리서치에서 파악된 정보]\n${researchCtx}`;
        if (planningCtx) contextBlock += `\n\n[현재까지 채워진 기획 정보]\n${planningCtx}`;
      } else {
        if (researchCtx) contextBlock += `\n\n[현재까지 채워진 리서치 정보]\n${researchCtx}`;
      }
      if (contextBlock) {
        contextBlock = `\n\n아래는 이 작품에 대해 이미 파악된 정보입니다. 추천·제안을 할 때 이 정보에 맞게 구체적으로 답하세요 (일반론 금지).${contextBlock}`;
      }

      // 원작 아카이브가 있으면 근거로 쓰도록 인덱스를 주입 (리서치·기획 탭)
      // 탭 성격에 맞게 안내 문구를 달리함 — 리서치는 "몇 권 몇 화" 조회, 기획은 원작 근거 활용
      if (context === 'research' || context === 'planning') {
        const archiveCtx = summarizeArchive(archiveData);
        if (archiveCtx) {
          const guide = context === 'research'
            ? '사용자가 "~한 장면 몇 화야?", "○○가 나오는 화는?"처럼 물으면 아래 인덱스에서 찾아 "N권 M화"로 정확히 답하세요. 인덱스에 없으면 모른다고 하세요.'
            : '아래는 이 작품 원작의 권/화별 요약입니다. 기획·제안·각색 방향을 논의할 때 원작의 설정·캐릭터·전개를 근거로 구체적으로 활용하고, 사용자가 "원작에서 ○○가 어땠지?", "그 장면 몇 화야?"처럼 물으면 인덱스에서 찾아 답하세요. 인덱스에 없는 내용은 지어내지 마세요.';
          contextBlock += `\n\n[원작 권/화별 요약 인덱스]\n${guide}\n${archiveCtx}`;
        }
      }

      systemPrompt = (context === 'research' ? RESEARCH_SYSTEM_PROMPT : PLANNING_SYSTEM_PROMPT) + contextBlock;
    }

    let result: AiResult = { text: '', usage: EMPTY_USAGE };

    // 일시적 과부하(503/429)는 자동 재시도 — 이전엔 재시도가 없어 Gemini "high demand" 503이 곧바로 오류로 표출됐음
    // 시리즈 구성만 출력 한도를 올린다. 구성표는 총평·아크·회차·정보공개·리스크를 한 번에 내놓아
    // 응답이 매우 길고, 기본 한도로는 중간에 잘려 JSON 파싱이 통째로 실패한다.
    // 그 외 탭은 undefined로 둬서 기존 동작(각 SDK 기본값)을 그대로 유지한다.
    // 아크 하나(최대 12화)는 여유롭게 8192면 충분하다. 뼈대·설계 노트는 더 짧다.
    // 구성 방향 3안은 안마다 커버범위·환산근거·시즌마무리·장단점을 다 쓰기 때문에 길다.
    // 4096으로는 마지막 안이 잘려 JSON이 통째로 깨지므로 아크와 같은 한도를 준다.
    const maxTokens = context !== 'series' ? undefined
      : seriesStage === 'arc' || seriesStage === 'proposals' ? 8192 : 4096;
    const claudeMax = maxTokens ?? 2048;  // Anthropic은 max_tokens가 필수

    result = await withRetry(() => {
      switch (model) {
        case 'gemini':        return callGemini(messages, systemPrompt, maxTokens);
        case 'claude-haiku':  return callClaude(messages, 'claude-haiku-4-5-20251001', systemPrompt, claudeMax);
        case 'claude-sonnet': return callClaude(messages, 'claude-sonnet-4-5', systemPrompt, claudeMax);
        case 'claude-fable':  return callClaude(messages, 'claude-fable-5', systemPrompt, claudeMax);
        case 'gpt-4o-mini':   return callOpenAI(messages, 'gpt-4o-mini', systemPrompt, maxTokens);
        case 'gpt-4o':        return callOpenAI(messages, 'gpt-4o', systemPrompt, maxTokens);
        case 'gpt-4.5':       return callOpenAI(messages, 'gpt-4.5-preview', systemPrompt, maxTokens);
        case 'gpt-5.6-sol':   return callOpenAI(messages, 'gpt-5.6-sol', systemPrompt, maxTokens);
        case 'gpt-5.6-luna':  return callOpenAI(messages, 'gpt-5.6-luna', systemPrompt, maxTokens);
        case 'gpt-5.6-terra': return callOpenAI(messages, 'gpt-5.6-terra', systemPrompt, maxTokens);
        default:              return callGemini(messages, systemPrompt, maxTokens);
      }
    }, model);

    const { text, usage } = result;

    // JSON 블록 추출 — 모델이 펜스를 조금 다르게 써도(공백/대소문자/펜스 누락) 잡히도록 관대하게 매칭
    let extracted: Partial<PlanningData> | Partial<ResearchData> = {};
    let cleanText = text;

    const fenced = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*(\{[\s\S]*?\})\s*```/);
    if (fenced) {
      const parsed = parseLooseJson(fenced[1]);
      if (parsed && typeof parsed === 'object') {
        extracted = parsed as typeof extracted;
        cleanText = text.replace(fenced[0], '').trim();
      }
    }
    // 펜스가 아예 없이 본문에 JSON 객체만 온 경우도 시도 (series 등 대형 JSON에서 종종 발생)
    if (Object.keys(extracted).length === 0) {
      const bare = text.match(/\{[\s\S]*?"(?:episodes|proposals|skeletons|title|similarWorks|originalTitle)"[\s\S]*\}/);
      if (bare) {
        const parsed = parseLooseJson(bare[0]);
        if (parsed && typeof parsed === 'object') {
          extracted = parsed as typeof extracted;
          cleanText = text.replace(bare[0], '').trim();
        }
      }
    }
    // 응답이 출력 한도에 걸려 닫는 펜스도 없이 잘린 경우 — 여는 펜스 뒤 전체를 복구 시도
    if (Object.keys(extracted).length === 0) {
      const open = text.match(/```(?:json)?\s*([\s\S]*)$/i);
      const parsed = open ? parseLooseJson(open[1]) : null;
      if (parsed && typeof parsed === 'object') {
        extracted = parsed as typeof extracted;
        cleanText = text.slice(0, text.indexOf(open![0])).trim();
      }
    }

    if (context === 'series' && Object.keys(extracted).length === 0) {
      console.warn(`[chat] series/${seriesStage} JSON 추출 실패 — model=${model}, 응답 ${text.length}자, 끝부분: ${text.slice(-200)}`);
    }

    // 리서치 탭에서 "○○ 리서치해줘"처럼 특정 원작 자동조사를 요청받으면,
    // 클라이언트가 이어서 웹 검색(discover)을 실행하도록 action을 내려준다.
    // needsAutoDiscover는 보고서 필드가 아니므로 extracted에서 제거한다.
    let action: { type: 'discover'; title: string } | null = null;
    if (context === 'research') {
      const ex = extracted as Record<string, unknown>;
      const title = typeof ex.originalTitle === 'string' ? ex.originalTitle.trim() : '';
      if (ex.needsAutoDiscover === 'yes' && title) {
        action = { type: 'discover', title };
      }
      delete ex.needsAutoDiscover;
    }

    return { text: cleanText, extracted: extracted as Record<string, unknown>, usage, action };
  } catch (e) {
    // 호출자(라우트/작업 실행기)가 상태 코드나 실패 사유로 옮기도록 그대로 올린다
    console.error(e);
    throw e;
  }
}
