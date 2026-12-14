import { useEffect, useRef, useState } from "react";

// 동의 문구가 바뀌면 키 버전을 올려 다시 동의를 받는다
const STORAGE_KEY = "scamshield.consent.v3";

export function hasConsented(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== null;
}

/** 마이크를 켜기 전에 [필수] 수집·이용 동의와 [필수] 국외 이전 동의를 따로 받는다. */
export function ConsentDialog({ onAgree, onCancel }: { onAgree: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [collect, setCollect] = useState(false);
  const [overseas, setOverseas] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="consent" aria-labelledby="consent-title" onCancel={onCancel}>
      <h2 id="consent-title">개인정보 처리 동의</h2>
      <p className="sub">ScamShield는 통화 중 사기 위험을 알려드리기 위해 아래와 같이 개인정보를 처리합니다.</p>

      <section className="consent-section">
        <h3>[필수] 개인정보 수집·이용</h3>
        <dl>
          <dt>수집 항목</dt>
          <dd>통화 중 내 마이크 음성, 음성을 변환한 발화 텍스트, 채팅 메시지와 채팅에 입력한 링크·계좌·전화번호</dd>
          <dt>이용 목적</dt>
          <dd>실시간 사기 위험 분석과 경고</dd>
          <dt>보유 기간</dt>
          <dd>음성은 텍스트로 변환만 하고 저장하지 않습니다. 발화 텍스트·채팅·분석 결과는 통화방의 마지막 이용일로부터 1년간 보관한 뒤 자동으로 삭제합니다.</dd>
        </dl>
        <label className="consent-check">
          <input type="checkbox" checked={collect} onChange={(e) => setCollect(e.target.checked)} />
          개인정보 수집·이용에 동의합니다
        </label>
      </section>

      <section className="consent-section">
        <h3>[필수] 개인정보 국외 이전</h3>
        <dl>
          <dt>이전받는 자</dt>
          <dd>Anthropic PBC(미국) – 위험 분석 · Google LLC(미국) – 링크 안전 검사 · TypeSafe([국가 확인 필요]) – 위험 분석</dd>
          <dt>이전 항목</dt>
          <dd>발화 텍스트, 채팅 메시지, 링크</dd>
          <dt>시기·방법</dt>
          <dd>분석할 때마다 암호화된 네트워크로 실시간 전송</dd>
          <dt>이용 목적·보유 기간</dt>
          <dd>사기 위험 분석 · 각 사 정책에 따름 [확인 필요]</dd>
        </dl>
        <label className="consent-check">
          <input type="checkbox" checked={overseas} onChange={(e) => setOverseas(e.target.checked)} />
          개인정보 국외 이전에 동의합니다
        </label>
      </section>

      <p className="consent-note">
        내 발화 텍스트와 분석 결과는 같은 방의 참가자 모두에게 보입니다. 동의를 거부할 수 있으나, 거부하면 통화와
        사기 탐지 기능을 이용할 수 없습니다.{" "}
        <a href="/privacy.html" target="_blank" rel="noreferrer">개인정보 처리방침 전문</a>
      </p>
      <div className="consent-actions">
        <button type="button" onClick={onCancel}>취소</button>
        <button
          type="button"
          className="primary"
          disabled={!collect || !overseas}
          onClick={() => {
            localStorage.setItem(STORAGE_KEY, new Date().toISOString());
            onAgree();
          }}
        >
          동의하고 시작
        </button>
      </div>
    </dialog>
  );
}
