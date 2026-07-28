// 기획·리서치 내용을 TXT/PDF로 내보내는 로직.
// page.tsx 안에 있던 것을 옮긴 것 — React 상태를 인자로 받는 순수 함수라 컴포넌트와 분리해도 동작이 같다.
import type { PlanningData, ResearchData, WorkType, SeriesPlan } from '@/types';
import type { ExportScope } from '@/app/components/AppHeader';
import { FIELDS as PLANNING_FIELDS } from '@/app/components/PlanningPanel';
import { RESEARCH_SECTIONS } from '@/app/components/ResearchPanel';

export interface ExportSection {
  heading: string;
  fields: { label: string; value: string }[];
}

type Sentiment = ResearchData['sentiment'];

const WORK_TYPE_LABELS: Record<WorkType, string> = {
  undecided: '미정',
  original: '오리지널',
  adaptation: '원작 각색',
  series: '시리즈물',
  feature: '장편(극장판)',
};

// PDF 내보내기용: 긴 필드 값을 문장 단위 조각으로 나눈다 (문장 끝 부호·줄바꿈 뒤에서 끊음).
// 각 조각을 span으로 감싸 페이지 분할 후보로 삼으면, 한 문단이 페이지보다 길어도 문장 사이에서 끊긴다.
// 구분 부호는 앞 조각에 포함해서 원문 문자가 손실되지 않도록 한다 (white-space:pre-wrap로 렌더).
export function splitSentences(text: string): string[] {
  const parts = text.match(/[\s\S]*?(?:[.!?。…]+|\n|$)/g);
  const chunks = (parts ?? [text]).filter((p) => p.length > 0);
  return chunks.length > 0 ? chunks : [text];
}

/** 시리즈 구성안을 내보내기 섹션으로 만든다 (구성이 비어 있으면 빈 배열). */
function buildSeriesSections(seriesPlan?: SeriesPlan): ExportSection[] {
  if (!seriesPlan) return [];
  const episodes = (seriesPlan.episodes ?? []).filter(
    (e) => e.number || e.title || e.sourceRange || e.summary
      || e.keyLocations || e.hook || e.adaptationNote || e.productionNote,
  );
  const arcs = (seriesPlan.arcs ?? []).filter((a) => a.name || a.episodeRange || a.conflict || a.goal);
  if (episodes.length === 0 && arcs.length === 0 && !seriesPlan.overview) return [];

  const sections: ExportSection[] = [];

  // 1. 구성 총평 + 적용한 구성 방향의 근거
  const overviewFields = [
    seriesPlan.overview && { label: '구성 총평', value: seriesPlan.overview },
    seriesPlan.appliedLabel && {
      label: '적용 구성안',
      value: `${seriesPlan.appliedLabel}안${seriesPlan.appliedTitle ? ` — ${seriesPlan.appliedTitle}` : ''}`,
    },
    seriesPlan.runtimeBasis && { label: '이 범위로 끊은 근거', value: seriesPlan.runtimeBasis },
    seriesPlan.seasonEnding && { label: '시즌 마무리 · 남기는 궁금증', value: seriesPlan.seasonEnding },
  ].filter(Boolean) as { label: string; value: string }[];
  if (overviewFields.length > 0) sections.push({ heading: '시리즈 구성 — 총평', fields: overviewFields });

  // 2. 아크 구조
  if (arcs.length > 0) {
    sections.push({
      heading: '시리즈 구성 — 아크 구조',
      fields: arcs.map((a, i) => ({
        label: `${a.name || `아크 ${i + 1}`}${a.episodeRange ? ` (${a.episodeRange})` : ''}`,
        value: [
          a.conflict && `핵심 갈등: ${a.conflict}`,
          a.goal && `도달점: ${a.goal}`,
        ].filter(Boolean).join('\n'),
      })),
    });
  }

  // 3. 화별 구성표
  if (episodes.length > 0) {
    sections.push({
      heading: '시리즈 구성 — 화별 구성표',
      fields: episodes.map((e, i) => ({
        label: `${e.number || i + 1}화${e.title ? ` — ${e.title}` : ''}`,
        value: [
          e.sourceRange && `원작 사용 범위: ${e.sourceRange}`,
          e.summary && `핵심 사건: ${e.summary}`,
          e.keyLocations && `주요 장소: ${e.keyLocations}`,
          e.hook && `훅·클리프행어: ${e.hook}`,
          e.adaptationNote && `각색 메모: ${e.adaptationNote}`,
          e.productionNote && `제작 난이도 메모: ${e.productionNote}`,
        ].filter(Boolean).join('\n'),
      })),
    });
  }

  // 4~5. 정보 공개 설계 / 리스크 및 보완
  const closingFields = [
    seriesPlan.infoReveal && { label: '정보 공개 설계', value: seriesPlan.infoReveal },
    seriesPlan.risks && { label: '리스크 및 보완', value: seriesPlan.risks },
  ].filter(Boolean) as { label: string; value: string }[];
  if (closingFields.length > 0) sections.push({ heading: '시리즈 구성 — 설계 노트', fields: closingFields });

  return sections;
}

/** 내보낼 범위에 맞춰 섹션 목록을 만든다. */
export function buildExportSections(
  scope: ExportScope,
  planning: PlanningData,
  research: ResearchData,
  seriesPlan?: SeriesPlan,
): ExportSection[] {
  const sections: ExportSection[] = [];

  if (scope === 'planning' || scope === 'all') {
    const fields = PLANNING_FIELDS.filter((f) => planning[f.key]).map((f) => ({
      label: f.label,
      value: f.key === 'workType' ? WORK_TYPE_LABELS[planning.workType as WorkType] : planning[f.key],
    }));
    // 인물 카드(이름/설명/특징)를 한 덩어리 텍스트로 합친다
    const charText = (c: { name: string; description: string; traits: string }): string => {
      const parts: string[] = [];
      if (c.description) parts.push(c.description);
      if (c.traits) parts.push(`특징: ${c.traits}`);
      return parts.length ? `${c.name || '(이름 미정)'} — ${parts.join(' / ')}` : (c.name || '');
    };
    const prot = planning.protagonist;
    if (prot && (prot.name || prot.description || prot.traits)) {
      fields.push({ label: '주인공', value: charText(prot) });
    }
    const charLines = (planning.characters ?? [])
      .filter((c) => c.name || c.description || c.traits)
      .map(charText);
    if (charLines.length > 0) {
      fields.push({ label: '주요 등장인물', value: charLines.join('\n') });
    }
    sections.push({ heading: '기획 정보', fields });
  }

  // 시리즈 구성 — 총평 → 아크 → 화별 구성표 → 정보 공개 설계 → 리스크 순.
  // 기획 문서와 함께 쓰이기도 하고 구성표만 따로 돌리기도 해서 'planning'·'series' 양쪽 범위에 포함한다.
  if (scope === 'planning' || scope === 'series' || scope === 'all') {
    sections.push(...buildSeriesSections(seriesPlan));
  }

  if (scope === 'research' || scope === 'all') {
    for (const s of RESEARCH_SECTIONS) {
      const fields = s.groups
        .flatMap((g) => g.fields)
        .map((f) => ({ label: f.label, value: String(research[f.key] ?? '') }))
        .filter((f) => f.value);

      // 플랫폼 공식 지표 섹션엔 플랫폼별 지표 표를 앞에 붙임 (없으면 "확인 필요"로 정직하게 표기)
      if (s.groups.some((g) => g.label === '플랫폼 공식 지표')) {
        const rows = research.platformMetrics
          .filter((m) => m.platform || m.views || m.rating || m.url)
          .map((m) => `${m.platform || '(플랫폼)'}: 조회 ${m.views || '—'} · 평점 ${m.rating || '—'}${m.url ? ` (${m.url})` : ''}`);
        fields.unshift({
          label: '플랫폼별 지표',
          value: rows.length > 0 ? rows.join('\n') : '확인 필요 (플랫폼 수치 미수집)',
        });
      }

      // 시장 리서치 섹션엔 분석 완료된 경쟁작 카드를 작품별로 붙여서 내보냄
      if (s.heading === '시장 리서치') {
        const analyzed = (research.competitors ?? []).filter((c) => c.status === 'done');
        for (const c of analyzed) {
          const rows = [
            c.summary && `요약: ${c.summary}`,
            c.strengths && `장점: ${c.strengths}`,
            c.cliches && `클리셰: ${c.cliches}`,
            c.marketPosition && `시장 포지션: ${c.marketPosition}`,
            c.avoid && `피해야 할 것: ${c.avoid}`,
            c.leverage && `활용 방안: ${c.leverage}`,
            c.differentiation && `차별화 방안: ${c.differentiation}`,
          ].filter(Boolean) as string[];
          if (rows.length > 0) fields.push({ label: `경쟁작 분석 — ${c.title}`, value: rows.join('\n') });
        }
      }

      // 독자 반응 섹션엔 감정 비율(도넛 차트 데이터)을 텍스트로도 남김 — 내보내기에서 사라지지 않도록
      if (s.groups.some((g) => g.label === '독자 반응 분석') && research.sentiment) {
        const { positive, negative, neutral } = research.sentiment;
        const total = positive + negative + neutral;
        if (total > 0) {
          const pct = (n: number) => Math.round((n / total) * 100);
          fields.unshift({
            label: '독자 감정 비율',
            value: `긍정 ${pct(positive)}% · 부정 ${pct(negative)}% · 중립 ${pct(neutral)}%`,
          });
        }
      }

      if (fields.length > 0) sections.push({ heading: s.heading, fields });
    }
  }

  return sections;
}

export function exportAsTxt(sections: ExportSection[], title: string): void {
  const lines = [`# ${title}`, ''];
  for (const s of sections) {
    lines.push(`## ${s.heading}`, '');
    for (const f of s.fields) lines.push(`**${f.label}**: ${f.value}`);
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${title}.txt` });
  a.click();
  URL.revokeObjectURL(a.href);
}

// PDF 내보내기용 감정 비율 도넛 SVG (화면 컴포넌트와 동일한 stroke-dasharray 방식)
function sentimentDonutSvg(sentiment: Sentiment): string {
  if (!sentiment) return '';
  const total = sentiment.positive + sentiment.negative + sentiment.neutral;
  if (total <= 0) return '';
  const segs = [
    { label: '긍정', value: sentiment.positive, color: '#10b981' },
    { label: '부정', value: sentiment.negative, color: '#f43f5e' },
    { label: '중립', value: sentiment.neutral, color: '#9ca3af' },
  ];
  const r = 42, c = 2 * Math.PI * r;
  let offset = 0;
  const arcs = segs.map((seg) => {
    const dash = (seg.value / total) * c;
    const el = `<circle cx="56" cy="56" r="${r}" fill="none" stroke="${seg.color}" stroke-width="14" stroke-dasharray="${dash} ${c - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 56 56)" />`;
    offset += dash;
    return el;
  }).join('');
  const legend = segs.map((seg) =>
    `<div style="display:flex; align-items:center; gap:6px; font-size:12px; margin:3px 0;"><span style="width:11px; height:11px; background:${seg.color}; display:inline-block; border-radius:2px;"></span><span style="width:32px;">${seg.label}</span><b>${Math.round((seg.value / total) * 100)}%</b></div>`
  ).join('');
  // 독자 감정 비율 텍스트 필드(원작 콘텐츠 분석 섹션) 바로 아래에 끼워 넣을 것이므로
  // 별도 섹션 제목(h2) 없이 차트만 반환 — pdf-block 클래스로 페이지 분할 시 안 잘리게 보호
  return `
      <div class="pdf-block" style="display:flex; align-items:center; gap:24px; padding:10px 4px 4px;">
        <svg width="112" height="112" viewBox="0 0 112 112"><circle cx="56" cy="56" r="${r}" fill="none" stroke="#e5e7eb" stroke-width="14" />${arcs}</svg>
        <div>${legend}</div>
      </div>`;
}

export async function exportAsPdf(sections: ExportSection[], title: string, sentiment: Sentiment): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const html2canvas = (await import('html2canvas')).default;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // 화면 밖에 실제 렌더링해서 캡처 → 인쇄 다이얼로그 없이 바로 PDF 파일로 다운로드
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed; left:-9999px; top:0; width:700px; padding:40px; background:#ffffff; font-family:"Malgun Gothic","Apple SD Gothic Neo",sans-serif; color:#1f2937;';
  container.innerHTML = `
      <h1 class="pdf-block" style="font-size:20px; margin:0 0 4px; color:#1e3a5f;">${esc(title)}</h1>
      <p class="pdf-block" style="font-size:11px; color:#6b7280; margin:0 0 24px;">원작 IP 분석 · 애니메이션 기획 자료</p>
      ${sections.map((s) => `
        <h2 class="pdf-block" style="font-size:13px; margin:24px 0 10px; background:#1e3a5f; color:#ffffff; padding:7px 12px; border-left:4px solid #059669;">${esc(s.heading)}</h2>
        ${s.fields.map((f) => `
          <p class="pdf-block" style="font-size:11px; color:#1e3a5f; font-weight:600; margin:8px 0 2px;">${esc(f.label)}</p>
          <p class="pdf-block" style="font-size:12px; line-height:1.7; margin:0 0 10px; white-space:pre-wrap;">${splitSentences(f.value).map((s2) => `<span class="pdf-break">${esc(s2)}</span>`).join('')}</p>
          ${f.label === '독자 감정 비율' ? sentimentDonutSvg(sentiment) : ''}
        `).join('')}
      `).join('')}
    `;
  document.body.appendChild(container);

  // 페이지를 나눌 때 텍스트 중간이 잘리지 않도록, 안전하게 끊을 수 있는 지점(하단 경계)을 미리 모은다.
  // - .pdf-block: 제목·라벨·차트 등 통째로 움직여야 하는 블록
  // - .pdf-break: 문장 단위 span — 긴 문단도 문장 사이에서 끊을 수 있게 함
  // span은 여러 줄에 걸치면 offsetTop이 부정확하므로 getBoundingClientRect로 컨테이너 상단 기준 좌표를 잰다.
  const containerTop = container.getBoundingClientRect().top;
  const blockBottomsCss = Array.from(container.querySelectorAll<HTMLElement>('.pdf-block, .pdf-break'))
    .map((el) => el.getBoundingClientRect().bottom - containerTop)
    .sort((a, b) => a - b);

  // jsPDF의 doc.html() 네이티브 텍스트 렌더러는 기본 폰트(Helvetica)가 한글을 지원하지 않아
  // 한글이 빈칸으로 나온다 — html2canvas로 화면을 그대로 이미지 캡처해서 페이지 단위로 붙여넣는다.
  const canvas = await html2canvas(container, { backgroundColor: '#ffffff', scale: 2 });
  // CSS px → 캔버스 px 배율 (scale 옵션과 별개로 실측 비율을 써서 오차 방지)
  const cssToCanvas = canvas.width / container.offsetWidth;
  const blockBottomsPx = blockBottomsCss.map((b) => b * cssToCanvas);
  document.body.removeChild(container);

  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = 555;    // A4 폭(595pt)에서 좌우 여백(20pt×2) 뺀 값
  const pageHeightPt = 802; // A4 높이(842pt)에서 상하 여백(20pt×2) 뺀 값
  // canvas.width 기준으로 한 페이지분 캔버스 픽셀 높이 계산 (margin 제외)
  const pageHeightPx = (pageHeightPt / pageWidth) * canvas.width;

  // DOM에서 잰 경계는 html2canvas가 렌더한 캔버스와 미세하게 어긋날 수 있다
  // (복제 문서에서 폰트·줄바꿈이 달라지기 때문). 그대로 자르면 글자 가운데가 잘리므로,
  // 자를 지점에서 위로 올라가며 "완전히 비어 있는 가로줄"을 찾아 거기서 자른다.
  const srcCtx = canvas.getContext('2d');
  function findBlankCut(preferred: number, lowerLimit: number): number {
    if (!srcCtx) return preferred;
    const target = Math.floor(preferred);
    const searchTop = Math.max(Math.floor(lowerLimit) + 1, target - 500);
    const h = target - searchTop;
    if (h <= 0) return preferred;
    try {
      const strip = srcCtx.getImageData(0, searchTop, canvas.width, h).data;
      for (let y = h - 1; y >= 0; y--) {
        let blank = true;
        for (let x = 0; x < canvas.width; x += 2) {  // 2px 간격 샘플링 — 속도 확보
          const i = (y * canvas.width + x) * 4;
          if (strip[i] < 250 || strip[i + 1] < 250 || strip[i + 2] < 250) { blank = false; break; }
        }
        if (blank) return searchTop + y;
      }
    } catch { /* 캔버스를 읽을 수 없으면 원래 경계 사용 */ }
    return preferred;
  }

  let renderedHeight = 0;
  let first = true;
  while (renderedHeight < canvas.height) {
    const maxBottom = Math.min(canvas.height, renderedHeight + pageHeightPx);
    // 이 페이지 구간 안에서 블록 중간을 지나지 않는 가장 아래쪽 경계를 찾아 거기서 자른다.
    // 블록 하나가 한 페이지보다 커서 안전한 경계가 없으면(예: 아주 긴 줄거리) 어쩔 수 없이 그대로 자른다.
    const safeBottoms = blockBottomsPx.filter((b) => b > renderedHeight + 1 && b <= maxBottom);
    const preferred = safeBottoms.length > 0 ? safeBottoms[safeBottoms.length - 1] : maxBottom;
    // 마지막 페이지는 끝까지 그대로 싣는다 (여백 탐색 불필요)
    let sliceEnd = maxBottom >= canvas.height ? canvas.height : findBlankCut(preferred, renderedHeight);
    // 소수 좌표로 자르면 페이지마다 미세하게 밀려 누적되므로 정수로 맞춘다
    sliceEnd = Math.min(canvas.height, Math.round(sliceEnd));
    if (sliceEnd <= renderedHeight) sliceEnd = Math.min(canvas.height, Math.round(maxBottom));  // 진행 정지 방어
    const sliceHeight = sliceEnd - renderedHeight;
    const sliceCanvas = document.createElement('canvas');
    sliceCanvas.width = canvas.width;
    sliceCanvas.height = sliceHeight;
    const ctx = sliceCanvas.getContext('2d')!;
    ctx.drawImage(canvas, 0, renderedHeight, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);
    if (!first) pdf.addPage();
    const sliceHeightPt = sliceHeight * (pageWidth / canvas.width);
    pdf.addImage(sliceCanvas.toDataURL('image/png'), 'PNG', 20, 20, pageWidth, sliceHeightPt);
    renderedHeight = sliceEnd;
    first = false;
  }
  pdf.save(`${title}.pdf`);
}
