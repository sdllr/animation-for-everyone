import { NextRequest, NextResponse } from 'next/server';
import { runChat, transientStatus, quotaExhausted, providerErrorHint, BudgetLockedError, type ChatPayload } from '@/lib/chat/engine';

// 실제 구현은 lib/chat/engine.ts에 있다 — 작업 실행기(app/api/jobs)도 같은 함수를 쓴다.
// 이 라우트는 브라우저가 응답을 끝까지 기다리는 기존 방식(채팅·리서치·아카이브 Q&A)용이다.
export async function POST(req: NextRequest) {
  try {
    const payload = (await req.json()) as ChatPayload;
    return NextResponse.json(await runChat(payload));
  } catch (e) {
    if (e instanceof BudgetLockedError) {
      return NextResponse.json({ error: e.message }, { status: 402 });
    }
    // 크레딧·쿼터 소진은 재시도해도 안 풀리므로 "혼잡"과 구분해서 안내한다.
    // 원문 메시지를 함께 보여줘 오탐이 나더라도 사용자가 바로 실제 원인을 볼 수 있게 한다.
    if (quotaExhausted(e)) {
      const hint = providerErrorHint(e);
      return NextResponse.json(
        { error: `이 모델의 API 크레딧·쿼터가 소진됐어요. 다른 모델을 선택하거나 해당 제공사 콘솔에서 결제·쿼터를 확인해주세요.${hint ? ` (${hint})` : ''}` },
        { status: 402 },
      );
    }
    // 재시도 후에도 과부하면 사용자에게 "잠시 후 재시도/모델 변경"을 안내 (막연한 오류 메시지 대신)
    if (transientStatus(e)) {
      return NextResponse.json(
        { error: 'AI 서버가 잠시 혼잡해요. 잠시 후 다시 시도하거나 다른 모델을 선택해주세요.' },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: '오류가 발생했습니다.' }, { status: 500 });
  }
}
