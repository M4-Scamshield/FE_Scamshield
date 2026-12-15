import type { LookupAnalysis, UrlAnalysis } from "../../api/analysis/analysisApi";

export type ChatCheckResult = UrlAnalysis | LookupAnalysis;

export type ChatUrlStatus = "checking" | "safe" | "danger" | "unavailable";
export interface ChatUrlCheck {
  status: ChatUrlStatus;
  reason: string;
  results: ChatCheckResult[];
  retryable?: boolean;
}

export const CHAT_URL_LABELS: Record<ChatUrlStatus, string> = {
  checking: "검사 중", safe: "안전", danger: "위험", unavailable: "확인불가",
};
export const chatMessageKey = (senderId: string, messageId: string) => JSON.stringify([senderId, messageId]);

// BE ChatController와 같은 입구 규칙. 최종 추출·정규화·판정은 서버가 담당한다.
const URL_CANDIDATE = /https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?<![\w@./-])(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}(?![\w@.-])(?::\d+)?(?:[/\?#][^\s<>"']*)?/gi;
export function containsChatUrl(text: string): boolean {
  return [...text.matchAll(URL_CANDIDATE)].some(([match]) => {
    const candidate = match.replace(/[.,!?;:，。！？、)\]}]+$/, "");
    try {
      const url = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
      return !!url.hostname && !url.username && !url.password && !candidate.includes("\\")
        && (url.protocol === "http:" || url.protocol === "https:");
    } catch { return false; }
  });
}

// 에이전트 extract_numbers와 같은 규칙. URL을 빼고 숫자·하이픈 묶음을 전화번호, 10~14자리를 계좌로 본다.
const NUMBER_CANDIDATE = /(?<!\d)\d(?:-?\d)*(?!\d)/g;
const PHONE = /^(?:01[016789]|02|0[3-7]\d)\d{7,8}$/;
const REP_PHONE = /^1[5-9]\d\d-\d{4}$/;
export function containsChatNumber(text: string): boolean {
  return [...text.replace(URL_CANDIDATE, " ").matchAll(NUMBER_CANDIDATE)].some(([token]) => {
    const digits = token.replaceAll("-", "");
    return PHONE.test(digits) || REP_PHONE.test(token) || (digits.length >= 10 && digits.length <= 14);
  });
}

export function summarizeUrlResults(results: ChatCheckResult[]): ChatUrlCheck {
  // 완료된 미탐지 결과는 요청된 이진 UI에서 '안전'으로 표시한다.
  // 안전 보장은 아니므로 버튼을 누르면 한계를 알린다. 조회 오류는 별도로 유지한다.
  const statusFor = (result: ChatCheckResult): ChatUrlStatus => {
    if (result.judgment === "risky" || result.judgment === "caution") return "danger";
    if (result.judgment === "safe" || (result.judgment === "unknown" && result.tool?.status === "not_found")) return "safe";
    return "unavailable";
  };
  const priority: ChatUrlStatus[] = ["danger", "unavailable", "safe"];
  const status = priority.find((value) => results.some((result) => statusFor(result) === value)) ?? "unavailable";
  return { status, results, reason: results.find((result) => statusFor(result) === status)?.reason ?? "URL 검사 결과를 확인할 수 없어요." };
}
