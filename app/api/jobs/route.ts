import { NextRequest, NextResponse, after } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { runChat, transientStatus, quotaExhausted, providerErrorHint, BudgetLockedError, type ChatPayload } from '@/lib/chat/engine';
import { estimateCostUsd, type TokenUsage } from '@/lib/usage';

// AI 호출은 길다. after()는 이 라우트의 제한 시간 안에서만 돌기 때문에 넉넉히 잡는다.
// (Vercel은 요금제 상한까지만 적용하고, 로컬 개발 서버에는 제한이 없다.)
export const maxDuration = 300;

// 브라우저 대신 서버가 AI 작업을 수행하고 결과를 ai_jobs에 적는다.
// 요청 즉시 job id를 돌려주므로, 브라우저는 새로고침해도 그 id로 결과를 다시 확인할 수 있다.
export async function POST(req: NextRequest) {
  let body: { kind?: string; projectId?: string | null; request?: ChatPayload; meta?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
  }

  const { kind, projectId, request, meta } = body;
  if (!kind || !request) {
    return NextResponse.json({ error: 'kind와 request가 필요합니다.' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  }

  const { data, error } = await supabase
    .from('ai_jobs')
    .insert({
      user_id: session.user.id,
      project_id: projectId ?? null,
      kind,
      status: 'running',
      request,
      meta: meta ?? {},
    })
    .select('id')
    .single();

  if (error || !data) {
    return NextResponse.json({ error: error?.message ?? '작업을 만들지 못했습니다.' }, { status: 500 });
  }

  const jobId = data.id as string;
  // after() 안에서는 응답이 이미 끝나 쿠키를 쓸 수 없다. 지금 꺼낸 토큰으로 직접 쓰는 클라이언트를 만든다.
  const accessToken = session.access_token;

  after(async () => {
    const db = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        global: { headers: { Authorization: `Bearer ${accessToken}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    let result: Awaited<ReturnType<typeof runChat>>;
    try {
      result = await runChat(request);
      await db.from('ai_jobs')
        .update({ status: 'done', result, updated_at: new Date().toISOString() })
        .eq('id', jobId);
    } catch (e) {
      await db.from('ai_jobs')
        .update({ status: 'error', error: failureMessage(e), updated_at: new Date().toISOString() })
        .eq('id', jobId);
      return;
    }

    // 사용량은 반드시 서버에서 기록한다. 예전엔 브라우저가 결과를 받아올 때만 기록했는데,
    // 이 작업 큐의 존재 이유가 "브라우저가 떠나도 서버는 계속 돈다"는 것이다 —
    // 탭을 닫거나 새로고침하면 토큰은 다 쓰고 사용량은 영구히 누락됐다.
    // (시리즈 구성은 아크마다 8192 토큰까지 쓰는 가장 무거운 기능이라 누락 폭이 컸다.)
    // 결과 저장을 먼저 끝낸 뒤에 기록한다 — 사용량 기록이 실패해도 결과는 이미 안전하다.
    try {
      const row = usageRow({
        userId: session.user.id,
        userEmail: session.user.email ?? null,
        projectId: projectId ?? null,
        model: request.model ?? 'gemini',
        feature: kind,
        usage: result.usage,
      });
      // RLS가 `auth.uid() = user_id`를 요구하므로 사용자 토큰으로 만든 db를 그대로 쓴다.
      if (row) {
        const { error: usageErr } = await db.from('usage_logs').insert(row);
        if (usageErr) console.error('[jobs] 사용량 기록 실패:', usageErr.message);
      }
    } catch (e) {
      console.error('[jobs] 사용량 기록 예외:', e);
    }
  });

  return NextResponse.json({ jobId });
}

// usage_logs에 넣을 행을 만든다. 토큰이 하나도 없으면(사용량 미보고) null을 돌려 기록을 건너뛴다.
function usageRow(r: {
  userId: string; userEmail: string | null; projectId: string | null;
  model: string; feature: string; usage?: TokenUsage;
}) {
  const u = r.usage;
  if (!u) return null;
  if (!u.inputTokens && !u.outputTokens && !u.cachedInputTokens) return null;
  return {
    user_id: r.userId,
    user_email: r.userEmail,
    project_id: r.projectId,
    model: r.model,
    feature: r.feature,
    input_tokens: u.inputTokens,
    output_tokens: u.outputTokens,
    cached_input_tokens: u.cachedInputTokens,
    cost_usd: estimateCostUsd(r.model, u),
  };
}

// 사용자에게 그대로 보여줄 실패 사유. 원인별로 다음 행동이 다르므로 구분해서 남긴다.
function failureMessage(e: unknown): string {
  if (e instanceof BudgetLockedError) return e.message;
  // 크레딧·쿼터 소진은 기다려도 안 풀린다 — "혼잡"으로 안내하면 원인을 못 찾고 계속 재시도한다.
  // 오탐 가능성이 남아 있으므로 원문 메시지를 함께 보여줘 사용자가 실제 원인을 바로 확인할 수 있게 한다.
  if (quotaExhausted(e)) {
    const hint = providerErrorHint(e);
    return `이 모델의 API 크레딧·쿼터가 소진됐어요. 다른 모델을 선택하거나 해당 제공사 콘솔에서 결제·쿼터를 확인해주세요.${hint ? ` (${hint})` : ''}`;
  }
  if (transientStatus(e)) return 'AI 서버가 잠시 혼잡했어요. 다시 시도하거나 다른 모델을 선택해주세요.';
  return (e as { message?: string })?.message || '작업 중 오류가 발생했습니다.';
}
