// 設定 → スマホから操作: on and off, the address, letting a phone in, taking one out, and what phones asked for.
import { answerPairing, cancelPairing, copyText, loadRemoteLog, removeRemoteDevice, setRemote, setRemoteAwake, setRemoteStrict, startPairing } from '../logic/actions.js';
import { agoWord, clock } from '../logic/format.js';
import { store } from '../logic/store.js';
import { el, put, sync } from './dom.js';
import { icon } from './icons.js';

const DONE = { start: '新しい指示', send: '続きの指示', allow: '許可', refuse: '却下', answer: '回答', stop: '停止', unsend: '指示の取り消し', accept: '完了', reopen: '完了の取り消し' };

/** Something to copy with a click; it says so itself for a moment. */
const copyable = (text) => {
  const b = el('button', { type: 'button', class: 'cmd', title: 'クリックでコピー', onclick: async () => {
    if (!(await copyText(text))) return;
    b.textContent = 'コピーしました';
    setTimeout(() => { b.textContent = text; }, 1200);
  } }, text);
  return b;
};

/** `row` and `toggle` are the settings screen's own. Returns the rows and what keeps them current. */
export function remoteSettings({ row, toggle }) {
  const note = el('small', { class: 'wraps' });
  const on = toggle('スマホから操作', (v) => setRemote(v));
  const awake = toggle('作業中はスリープさせない', (v) => setRemoteAwake(v));
  const strict = toggle('厳格モード', (v) => setRemoteStrict(v));
  const address = el('div', { class: 'remote-address' });
  const pairing = el('div');
  const devices = el('div');
  const add = el('button', { type: 'button', onclick: () => startPairing() }, icon('plus', 's'), '端末を追加');
  const log = el('div', { class: 'remote-log' });
  const logBox = el('details', {}, el('summary', {}, 'スマホからの操作の記録'), log);
  const readLog = async () => {
    const r = await loadRemoteLog();
    if (r.status !== 200) return put(log, el('div', { class: 'note' }, '記録を読めませんでした'));
    put(log, !r.body.entries.length && el('div', { class: 'note' }, 'まだありません'),
      r.body.entries.map((e) => el('div', { class: 'note' }, `${agoWord(e.at)}  ${e.device}: ${DONE[e.kind] ?? e.kind}${e.about ? `「${e.about}」` : ''}${e.status === null ? ' — 途中で終了' : e.status === 200 ? '' : ' — 実行されませんでした'}`)));
  };
  logBox.addEventListener('toggle', () => logBox.open && readLog());
  const addRow = row('許可した端末', el('small', {}, 'ここで許可した端末だけが使えます'), add);
  const awakeRow = row('作業中はスリープさせない', el('small', { class: 'wraps' }, '実行中・判断待ちの間だけです。ふたを閉じたときや、手動のスリープは防げません'), awake);
  const strictRow = row('厳格モード', el('small', { class: 'wraps' }, 'オフ：スマホからの作業もワークスペースの「承認」の設定（既定はエージェントの審査）に従い、削除・push・デプロイ・送信だけは必ず確認します。オン：読み取りと作業フォルダ内の編集のほかは、すべて確認します'), strict);
  let sig = '';

  return {
    rows: [row('スマホから操作', note, on), address, addRow, pairing, devices, strictRow, awakeRow, logBox],
    update() {
      const r = store.state.remote;
      if (!r) return;
      on.checked = r.on;
      on.disabled = !r.available;
      awake.checked = r.keepAwake;
      strict.checked = r.strict;
      note.textContent = !r.available ? 'この起動方法では使えません'
        : r.error ? `いまは閉じています: ${r.error}`
          : r.open ? `オン・${r.account} の、許可した端末だけが使えます` : r.on ? '開いています…' : 'オフ。自分のTailscaleにつないだiPhoneから、指示・確認・承認・停止ができるようにします';
      note.classList.toggle('red', !!r.error);
      add.disabled = !r.open || !!r.pairing;
      addRow.hidden = strictRow.hidden = awakeRow.hidden = !r.on && !r.devices.length;
      const next = JSON.stringify([r.open, r.url, r.port, r.pairing]);
      if (next !== sig) {
        sig = next;
        const command = `tailscale serve --bg ${r.port}`;
        put(address, r.open && (r.url
          ? el('div', { class: 'note' }, 'iPhoneのSafariで開く: ', copyable(r.url))
          : el('div', { class: 'note' }, 'まだiPhoneからは届きません。PowerShellで次を1回だけ実行してください（クリックでコピー）: ', copyable(command))));
        const p = r.pairing;
        put(pairing, p && el('div', { class: 'remote-pairing', role: 'status' },
          p.asked
            ? [el('div', { class: 'ask' }, p.asked.allowed ? `「${p.asked.name}」を許可しました。端末の画面が切り替わるのを待っています…` : `「${p.asked.name}」からの操作を許可しますか？`),
                el('div', { class: 'note' }, `${p.asked.login} の端末です。覚えのない端末なら、許可しないでください。`),
                !p.asked.allowed && el('div', { class: 'acts' }, el('button', { type: 'button', class: 'danger', onclick: () => answerPairing(false) }, '許可しない'), el('span', { class: 'grow' }), el('button', { type: 'button', class: 'primary', onclick: () => answerPairing(true) }, '許可する'))]
            : [el('div', { class: 'note' }, `iPhoneの画面に、この番号を入れてください（${clock(new Date(p.expiresAt))}まで）`),
                el('div', { class: 'remote-code' }, `${p.code.slice(0, 4)} ${p.code.slice(4)}`),
                el('div', { class: 'acts' }, el('button', { type: 'button', onclick: () => cancelPairing() }, 'やめる'))]));
      }
      sync(devices, r.devices, (d) => d.id, (d) => `${d.name}|${agoWord(d.lastSeenAt)}`, (d) => row(d.name, el('small', {}, `最後に使ったのは${agoWord(d.lastSeenAt)}`),
        el('button', { type: 'button', class: 'danger', onclick: () => removeRemoteDevice(d.id) }, '解除')));
    },
  };
}
