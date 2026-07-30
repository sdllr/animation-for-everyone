import { createClient } from '@/lib/supabase/client';
import type { ChatResult } from '@/lib/chat/engine';

// 서버가 대신 수행하는 AI 작업. 브라우저가 응답을 붙들지 않으므로 새로고침해도 살아남는다.
export type JobKind = 'series-proposals' | 'series-skeleton' | 'series-arc' | 'series-closing';

export interface AiJob {
  id: string;
  kind: JobKind;
  status: 'running' | 'done' | 'error';
  result: ChatResult | null;
  error: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

// 서버 함수가 중간에 강제 종료되면 status가 'running'인 채로 남는다.
// 되살릴 방법이 없으므로 이 시간이 지나면 실패로 간주하고 사용자에게 재시도를 안내한다.
const STALE_AFTER_MS = 10 * 60 * 1000;

export function isStale(job: AiJob): boolean {
  return job.status === 'running' && Date.now() - new Date(job.updatedAt).getTime() > STALE_AFTER_MS;
}

interface JobRow {
  id: string; kind: JobKind; status: AiJob['status'];
  result: ChatResult | null; error: string | null;
  meta: Record<string, unknown> | null;
  created_at: string; updated_at: string;
}

function toJob(row: JobRow): AiJob {
  return {
    id: row.id, kind: row.kind, status: row.status,
    result: row.result, error: row.error, meta: row.meta ?? {},
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

const COLUMNS = 'id, kind, status, result, error, meta, created_at, updated_at';

// 작업을 서버에 맡기고 접수번호(id)만 받는다. 실제 수행은 서버가 이어서 한다.
export async function startJob(input: {
  kind: JobKind;
  projectId: string | null;
  request: unknown;
  meta?: Record<string, unknown>;
}): Promise<string> {
  const res = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok || !data.jobId) throw new Error(data.error || '작업을 시작하지 못했습니다.');
  return data.jobId as string;
}

export async function fetchJob(id: string): Promise<AiJob | null> {
  const { data, error } = await createClient().from('ai_jobs').select(COLUMNS).eq('id', id).maybeSingle();
  if (error || !data) return null;
  return toJob(data as JobRow);
}

// 새로고침 후 복구용 — 이 프로젝트에서 아직 돌고 있는 작업들
export async function fetchRunningJobs(projectId: string): Promise<AiJob[]> {
  const { data, error } = await createClient()
    .from('ai_jobs')
    .select(COLUMNS)
    .eq('project_id', projectId)
    .eq('status', 'running')
    .order('created_at', { ascending: true });
  if (error || !data) return [];
  return (data as JobRow[]).map(toJob);
}

// 끝날 때까지 주기적으로 확인한다. Realtime 대신 폴링을 쓰는 건 추가 설정이 필요 없고
// 연결이 끊겨도 다음 확인에서 저절로 회복되기 때문이다.
export async function waitForJob(
  id: string,
  opts: { intervalMs?: number; signal?: AbortSignal } = {},
): Promise<AiJob> {
  const interval = opts.intervalMs ?? 2500;
  for (;;) {
    if (opts.signal?.aborted) throw new Error('작업 확인이 중단되었습니다.');
    const job = await fetchJob(id);
    if (!job) throw new Error('작업을 찾을 수 없습니다.');
    if (job.status === 'done' || job.status === 'error') return job;
    if (isStale(job)) {
      return { ...job, status: 'error', error: '작업이 응답하지 않아 중단됐어요. 다시 시도해주세요.' };
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

// 작업 결과를 기존 코드가 쓰던 { rawText, extracted } 모양으로 맞춰준다
export function jobOutput(job: AiJob): { rawText: string; extracted: Record<string, unknown> } {
  return {
    rawText: typeof job.result?.text === 'string' ? job.result.text : '',
    extracted: (job.result?.extracted ?? {}) as Record<string, unknown>,
  };
}
