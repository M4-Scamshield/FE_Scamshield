import { useRef, useState } from "react";
import type { ParticipantInfo } from "../../services/webrtc/MeshClient";
import { useMiniCallWindow } from "../../hooks/call/useMiniCallWindow";
import { CloseIcon, MicIcon, MicOffIcon } from "../common/icons";
import { ParticipantVideo } from "./ParticipantVideo";
import "./MiniCall.css";

interface MiniCallProps {
  open: boolean;
  chatOpen: boolean;
  participant: ParticipantInfo | null;
  video: MediaStream | null;
  me: boolean;
  muted: boolean;
  speaking: boolean;
  danger: boolean;
  onReturn: () => void;
  onClose: () => void;
}

export function MiniCall({ open, chatOpen, participant, video, me, muted, speaking, danger, onReturn, onClose }: MiniCallProps) {
  const panelRef = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const { rect, dragging, moveProps } = useMiniCallWindow(panelRef, open, collapsed, chatOpen);
  return <aside ref={panelRef} className="mini-call" aria-label="미니 통화" hidden={!open || !participant}
    data-testid="mini-call" data-participant={participant?.id} data-speaking={speaking || undefined}
    data-collapsed={collapsed} data-dragging={dragging || undefined} data-risk={danger ? "danger" : undefined}
    style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
    <div className="mini-call-header">
      <button type="button" className="mini-call-move" aria-label="미니 통화창 이동" title="드래그하거나 방향키로 이동" {...moveProps}>
        {collapsed && <span>{participant?.name}</span>}
      </button>
      <button type="button" className="mini-call-control" aria-label={collapsed ? "미니 통화 펼치기" : "미니 통화 접기"}
        title={collapsed ? "미니 통화 펼치기" : "미니 통화 접기"} aria-expanded={!collapsed} aria-controls="mini-call-surface" onClick={() => setCollapsed((value) => !value)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d={collapsed ? "m7 14 5-5 5 5" : "M6 12h12"} /></svg>
      </button>
      <button type="button" className="mini-call-control" aria-label="미니 통화 닫기" title="미니 통화 닫기" onClick={onClose}>
        <CloseIcon />
      </button>
    </div>
    <button type="button" id="mini-call-surface" className="mini-call-surface" hidden={collapsed} data-video={!!video}
      aria-label={`${participant?.name ?? "참가자"} 카드 · 회의실로 돌아가기`} title="회의실로 돌아가기" onClick={onReturn}>
      {open && !collapsed && video && <ParticipantVideo stream={video} mirror={me} />}
      {!video && <span className="mini-call-avatar" aria-hidden="true">{Array.from(participant?.name ?? "")[0]}</span>}
      <span className="mini-call-caption">
        <span className="mini-call-name">{muted ? <MicOffIcon /> : <MicIcon />}<span>{participant?.name}{me ? " (나)" : ""}</span></span>
        {danger && <span className="mini-call-danger">위험 발화</span>}
      </span>
    </button>
  </aside>;
}
