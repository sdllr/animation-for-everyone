// AI 응답에서 JSON을 건져내는 헬퍼. 서버 라우트와 클라이언트 폴백이 함께 쓴다.

// 문자열 리터럴 밖에서 아직 닫히지 않은 괄호를 여닫은 순서대로 반환한다.
function openBrackets(s: string): string[] {
  const stack: string[] = [];
  let inStr = false, esc = false;
  for (const c of s) {
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') stack.pop();
  }
  return stack;
}

/**
 * JSON을 파싱하되, 응답이 출력 한도에 걸려 중간에 잘린 경우도 최대한 살린다.
 * 마지막으로 완결된 객체까지만 남기고 열린 괄호를 닫아 다시 시도한다 —
 * 12화짜리 구성표가 9화에서 잘렸을 때 전부 버리는 대신 9화까지 건지기 위한 것.
 */
export function parseLooseJson(raw: string): unknown | null {
  const text = raw.trim();
  try { return JSON.parse(text); } catch { /* 잘렸을 수 있으니 복구 시도 */ }

  // 뒤에서부터 완결된 '}' 지점을 훑으며, 거기까지 자른 뒤 괄호를 닫아 파싱해 본다
  let attempts = 0;
  for (let i = text.lastIndexOf('}'); i >= 0 && attempts < 200; i = text.lastIndexOf('}', i - 1)) {
    attempts++;
    const head = text.slice(0, i + 1);
    const closers = openBrackets(head).reverse().join('');
    try { return JSON.parse(head + closers); } catch { /* 더 앞으로 */ }
  }
  return null;
}
