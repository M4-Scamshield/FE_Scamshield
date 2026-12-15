import { useEffect, useId, useRef, useState } from "react";
import { ChatIcon, CloseIcon } from "../common/icons";
import { CHAT_MAX_LENGTH } from "../../types/chat";
import { useChatWindow } from "../../hooks/call/useChatWindow";
import type { useChatConversations } from "../../hooks/call/useChatConversations";
import { CHAT_URL_LABELS, chatMessageKey, type ChatUrlCheck } from "../../hooks/analysis/chatUrlState";
import "./ChatPanel.css";

interface ChatPanelProps {
  open: boolean;
  chat: ReturnType<typeof useChatConversations>;
  selfId?: string;
  ready: boolean;
  onSend: (text: string, recipientId?: string) => void;
  onClose: () => void;
  checks: Map<string, ChatUrlCheck>;
  onRetryCheck: (senderId: string, messageId: string) => void;
}

const clock = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit" });

export function ChatPanel({ open, chat, selfId, ready, onSend, onClose, checks, onRetryCheck }: ChatPanelProps) {
  const { conversationId, setConversationId, conversations, recipient, messages, draft, setDraft, unreadCounts, unreadCount } = chat;
  const [error, setError] = useState<string | null>(null);
  const [newMessages, setNewMessages] = useState(false);
  const canSend = conversationId ? !!recipient?.ready : ready;
  const latestMessage = messages.at(-1);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { rect, interacting, moveProps, resizeProps } = useChatWindow(panelRef, open);
  const atBottom = useRef(true);

  const scrollToLatest = () => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
    atBottom.current = true;
    setNewMessages(false);
  };

  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        scrollToLatest();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [open]);

  useEffect(() => {
    if (open) scrollToLatest();
    setError(null);
  }, [conversationId, open]);

  useEffect(() => {
    if (!open) return;
    if (atBottom.current || latestMessage?.senderId === selfId) scrollToLatest();
    else setNewMessages(true);
  }, [latestMessage, open, selfId]);

  useEffect(() => {
    if (open && atBottom.current) scrollToLatest();
  }, [checks, open]);

  const send = () => {
    if (!draft.trim()) return;
    if (!canSend) {
      setError(conversationId && !recipient?.ready && recipient?.departed ? "선택한 참가자가 통화를 나갔어요. 받는 사람을 다시 선택해 주세요." : "참가자와 채팅 연결을 기다리고 있어요. 잠시 후 다시 보내 주세요.");
      return;
    }
    try {
      onSend(draft, conversationId || undefined);
      setDraft("");
      setError(null);
      inputRef.current?.focus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "메시지를 보내지 못했어요. 다시 시도해 주세요.");
    }
  };

  return (
    <div ref={panelRef} id="call-chat-panel" className="chat-window" data-open={open} data-interacting={interacting || undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} aria-hidden={!open} inert={!open}
      onTransitionEnd={(event) => {
        if (event.target !== event.currentTarget || event.propertyName !== "opacity" || !open) return;
        if (document.activeElement?.getAttribute("aria-controls") === "call-chat-panel") inputRef.current?.focus({ preventScroll: true });
        if (atBottom.current) scrollToLatest();
      }}>
      <section className="call-chat" role="dialog" aria-modal="false" aria-labelledby="call-chat-title" onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}>
        <div className="chat-header">
          <button type="button" className="chat-move" aria-label="채팅창 이동" title="드래그하거나 방향키로 이동" {...moveProps}>
            <ChatIcon /><span id="call-chat-title">채팅</span>
          </button>
          <button type="button" className="chat-close" onClick={onClose} aria-label="채팅 닫기" title="채팅 닫기"><CloseIcon /></button>
        </div>
        <div className="chat-recipient-row">
          <select className="chat-recipient" aria-label="채팅 대화 선택" value={conversationId}
            onChange={(event) => {
              setConversationId(event.target.value);
              setError(null);
            }}>
            <option value="">모든 참가자{unreadCounts.get("") ? ` · 새 메시지 ${unreadCounts.get("")}` : ""}</option>
            {conversations.map((item, index) => <option key={item.id} value={item.id}>
              {item.name}{conversations.filter((other) => other.name === item.name).length > 1 ? ` (${conversations.slice(0, index + 1).filter((other) => other.name === item.name).length})` : ""}{item.departed ? " (퇴장)" : ""}{unreadCounts.get(item.id) ? ` · 새 메시지 ${unreadCounts.get(item.id)}` : ""}
            </option>)}
          </select>
          {unreadCount > 0 && <span className="chat-other-unread" role="status" aria-label={`다른 대화에 읽지 않은 메시지 ${unreadCount}개`}>새 메시지 {unreadCount}</span>}
        </div>
        <div className="chat-log-wrap">
          <div className="chat-log" role="log" aria-label="채팅 메시지" aria-live={open ? "polite" : "off"} aria-relevant="additions" ref={logRef} tabIndex={open ? 0 : -1}
            onScroll={(event) => {
              const log = event.currentTarget;
              atBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
              if (atBottom.current) setNewMessages(false);
            }}>
            {messages.length === 0 && <div className="chat-empty"><ChatIcon /><p>메시지로 대화를 나눠보세요</p></div>}
            {messages.map((message) => (
              <article key={`${message.senderId}-${message.id}`} className="chat-message" data-message-id={message.id} data-sender-id={message.senderId} data-self={message.senderId === selfId} data-private={message.recipientId !== undefined || undefined}>
                <div className="chat-message-meta"><strong>{message.senderName}{message.senderId === selfId ? " (나)" : ""}</strong>
                  <span className="chat-audience">{message.recipientId !== undefined ? (message.senderId === selfId ? `${message.recipientName ?? "참가자"}에게` : "나에게") : "전체"}</span>
                  <time dateTime={new Date(message.receivedAt).toISOString()}>{clock.format(message.receivedAt)}</time></div>
                <p>{message.text}</p>
                {checks.has(chatMessageKey(message.senderId, message.id)) && <ChatUrlBadge
                  check={checks.get(chatMessageKey(message.senderId, message.id))!}
                  onToggleNotice={() => { if (atBottom.current) requestAnimationFrame(scrollToLatest); }}
                  onRetry={() => onRetryCheck(message.senderId, message.id)} />}
              </article>
            ))}
          </div>
          {newMessages && <button type="button" className="chat-latest" onClick={scrollToLatest}>새 메시지 보기</button>}
        </div>
        <form className="chat-compose" onSubmit={(event) => { event.preventDefault(); send(); }}>
          <div className="chat-input-row">
            <textarea ref={inputRef} aria-label="채팅 메시지 입력" placeholder="메시지 입력" rows={2} maxLength={CHAT_MAX_LENGTH} value={draft}
              onChange={(event) => { setDraft(event.target.value); setError(null); }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  send();
                }
              }} />
            <button type="submit" className="chat-send" disabled={!canSend || !draft.trim()}>전송</button>
          </div>
          {error && <p className="chat-error" role="alert">{error}</p>}
        </form>
        <button type="button" className="chat-resize-corner" data-corner="top-left" aria-label="채팅창 크기 조절 (왼쪽 위)" title="드래그하거나 방향키로 크기 조절" {...resizeProps("top-left")} />
        <button type="button" className="chat-resize-corner" data-corner="bottom-right" aria-label="채팅창 크기 조절 (오른쪽 아래)" title="드래그하거나 방향키로 크기 조절" {...resizeProps("bottom-right")} />
      </section>
    </div>
  );
}

function ChatUrlBadge({ check, onRetry, onToggleNotice }: { check: ChatUrlCheck; onRetry: () => void; onToggleNotice: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const noticeId = useId();
  useEffect(() => setExpanded(false), [check.status]);
  const number = check.results.length > 0 && check.results.every((result) => "type" in result);
  const notice = number
    ? check.status === "safe" ? "사기 신고 이력이 없다는 뜻이며 안전을 보장하지 않아요. 송금·인증번호 전달 전에는 공식 번호로 다시 확인해 주세요."
      : check.status === "danger" ? `${check.reason} 송금하거나 개인정보를 알려주지 마세요.` : check.reason
    : check.status === "safe"
    ? "안전 표시는 사이트의 안전을 보장하지 않아요. 로그인 정보·인증번호 입력이나 파일 다운로드 전에는 주소를 다시 확인해 주세요."
    : check.status === "danger" ? "위험이 감지된 링크예요. 접속하거나 개인정보를 입력하지 마세요." : check.reason;
  const label = CHAT_URL_LABELS[check.status];
  return <div className="chat-url-check" data-status={check.status}>
    {check.status === "checking" ? <span className="chat-url-badge" role="status">{label}</span>
      : <button type="button" className="chat-url-badge" aria-label={`${number ? "번호 조회" : "URL 검사"}: ${CHAT_URL_LABELS[check.status]}`}
        aria-expanded={expanded} aria-controls={noticeId} onClick={() => { setExpanded((value) => !value); onToggleNotice(); }}>{label}</button>}
    {check.retryable && <button type="button" className="chat-url-retry" onClick={onRetry}>다시 검사</button>}
    <span id={noticeId} className="chat-url-notice" role="status" hidden={!expanded}>{notice}</span>
  </div>;
}
