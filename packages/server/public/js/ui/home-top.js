// The top right of the home screen: one button for everything that is not work itself (put-away work, schedules, usage,
// settings, updating), written out in words once opened. Beside it, only while it matters: a service that is signed out.
import { usableAgents } from '../logic/ai.js';
import { mb } from '../logic/format.js';
import { newVersionText } from '../logic/selectors.js';
import { store } from '../logic/store.js';
import { askUpdate } from './app-control.js';
import { el, put } from './dom.js';
import { icon } from './icons.js';
import { loginNotice } from './login-notice.js';
import { menuItem, openMenu } from './menu.js';
import { go } from './shell.js';
import { PROVIDER } from './vocabulary.js';

/** What the agents' processes take now: the menu's last line. */
const processes = () => {
  const r = store.state.resources;
  return el('div', { class: 'menu-foot', title: r.scope }, icon('chip', 's'), r.processCount ? `${r.processCount}プロセス ${mb(r.workingSetBytes)}` : 'エージェントは動いていません');
};

/** The node, and update() on every redraw. */
export function homeTop() {
  const more = el('button', { type: 'button', class: 'quiet ib home-menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('menu'));
  more.addEventListener('click', () => openMenu(more, ({ close }) => {
    const nv = newVersionText(store.state.newVersion);
    const item = (ic, label, title, to) => menuItem({ ic, label, title, onpick: () => { close(); go(to); } });
    const upd = menuItem({ ic: 'restore', label: store.updating ? '更新しています…' : nv ? '更新（新しい版があります）' : '更新', title: nv ? `${nv}（押すと取り込んで更新）` : 'ソースから作り直して開き直す', onpick: () => { close(); askUpdate(); } });
    upd.classList.add('update-item');
    upd.classList.toggle('has-new', !!nv && !store.updating);
    upd.disabled = !!store.updating;
    return [
      item('archive', 'アーカイブ', '片付けた作業 (Ctrl+H)', '#/archive'),
      item('clock', 'スケジュール', '決まった時刻に始める作業', '#/schedules'),
      item('gauge', '利用状況', '利用状況 (Ctrl+U)', '#/usage'),
      item('gear', '設定', '設定 (Ctrl+,)', '#/settings'),
      upd,
      processes(),
    ];
  }, 'メニュー', 'home-menu-list align-end'));
  const now = el('div', { class: 'home-now' });
  const node = el('div', { class: 'home-top' }, now, more);
  let sig = '';
  return {
    node,
    update() {
      const nv = newVersionText(store.state.newVersion);
      more.classList.toggle('has-new', !!nv && !store.updating);
      more.classList.toggle('busy', !!store.updating);
      more.title = store.updating ? '更新しています' : nv ?? 'メニュー';
      more.setAttribute('aria-label', nv ? `メニュー（${nv}）` : 'メニュー');
      const out = usableAgents().filter((p) => store.state.auth[p]?.loggedIn === false);
      const next = JSON.stringify([out, out.map((p) => store.state.auth[p].loginInProgress)]);
      if (next === sig) return;
      sig = next;
      put(now,
        out.map((p) => {
          const b = el('button', { type: 'button', class: 'quiet amber', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('login', 's'), `${PROVIDER[p]}にログイン`);
          b.addEventListener('click', () => openMenu(b, () => loginNotice(p), 'ログイン', 'login-menu align-end'));
          return b;
        }));
    },
  };
}
