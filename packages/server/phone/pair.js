// Letting this phone in: the number shown at the PC, then a yes at the PC.
import { $, el, fill } from '/dom.js';
import { ask } from '/link.js';

export function pairScreen({ again, paired, here }) {
  const code = el('input', { type: 'tel', class: 'code', maxlength: 9, placeholder: '00000000', autocomplete: 'one-time-code', 'aria-label': 'PCに出ている8桁の番号' });
  const err = el('div', { class: 'err', role: 'alert' });
  const goOn = el('button', { class: 'go' }, '次へ');
  const body = el('div', {},
    el('p', {}, 'PCのOrreryで「設定 → スマホから操作 → 端末を追加」を押し、出てきた8桁の番号を入れてください。'), code, err);
  fill($('plain'), el('div', { class: 'sheet' }, el('h1', {}, 'この端末を許可する'), body,
    !matchMedia('(display-mode: standalone)').matches && el('p', { class: 'small' }, '先に、Safariの共有ボタンから「ホーム画面に追加」をして、そのアイコンから開いてください。許可は、開いた場所ごとに別になることがあります。')));
  $('bar').className = 'bar';
  fill($('bar'), goOn);
  $('bar').hidden = false;
  goOn.addEventListener('click', async () => {
    err.textContent = '';
    goOn.disabled = true;
    const r = await ask('/p/pair', { code: code.value });
    goOn.disabled = false;
    if (r.status !== 200) return void (err.textContent = r.body.error ?? 'PCにつながりません');
    $('bar').hidden = true;
    fill(body, el('p', {}, `PCの画面に「${r.body.device}」の確認が出ています。「許可する」を押してください。`), el('p', { class: 'calm' }, '待っています…'), err);
    while (here(me)) {
      await new Promise((ok) => setTimeout(ok, 1500));
      const c = await ask('/p/pair/collect', { ticket: r.body.ticket });
      if (c.status === 0) continue;
      if (c.status === 200 && !c.body.paired) continue;
      if (c.status === 200) return paired();
      fill(body, el('p', { class: 'err' }, c.body.error ?? '許可されませんでした'), el('button', { onclick: again }, 'もう一度'));
      return;
    }
  });
  const me = { name: 'pair', update() {} };
  return me;
}
