// Composition root: builds every layer and wires them together, and is the one object the interface layer (HTTP)
// talks to. Layers, outermost first:
//   interface/      receives requests (HTTP routes, the state stream) and turns them into calls on this class
//   application/    does the work: use cases (sessions, accounts, secrets ...) and the supervisors the human should
//                   not have to be (scheduler: how many at once; checker: did it pass; reader: what is left for me)
//   #core           decides: the event-sourced state and the rules for answers, acceptance and completion
//   infrastructure/ writes and runs: SQLite, git worktrees, the shell, attached files
//   #provider-*, #host   the outside world: the agents and the operating system (one implementation per OS)
// Dependencies point inwards only; nothing below application/ knows HTTP exists.
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { ControlCore } from '#core';
import type { AttentionAnswer, ProviderId, ProviderSink, Settings, SideChatModel } from '#core';
import { CodexAdapter } from '#provider-codex';
import type { CodexStartOptions } from '#provider-codex';
import { ClaudeAdapter } from '#provider-claude';
import type { ClaudeOptions, ClaudeStartExtras } from '#provider-claude';
import { openPath as openPathOnHost, pickFolder as pickFolderDialog, protect, unprotect, workRoots } from '#host';
import { openTarget } from './application/open-path.ts';
import { SqliteStore } from './infrastructure/sqlite-store.ts';
import { Worktrees } from './infrastructure/worktree.ts';
import { AttachmentFiles } from './infrastructure/attachment-files.ts';
import { tailscale } from './infrastructure/tailscale.ts';
import type { Tailscale } from './infrastructure/tailscale.ts';
import { pullRequestOf } from './infrastructure/shell.ts';
import { postHook } from './infrastructure/webhook.ts';
import type { HookMessage } from './infrastructure/webhook.ts';
import { runScript } from './infrastructure/script-runner.ts';
import type { RunScript } from './infrastructure/script-runner.ts';
import type { SummaryInput } from '../../provider-shared/src/schedule-summary.ts';
import { ChosenSpeech } from './infrastructure/speech.ts';
import type { Speech } from './infrastructure/speech.ts';
import { Accounts } from './application/accounts.ts';
import { Assistant } from './application/assistant.ts';
import { Checker } from './application/checker.ts';
import { HttpError } from './application/errors.ts';
import { Guard } from './application/guard.ts';
import { Held } from './application/held.ts';
import { Housekeeping } from './application/housekeeping.ts';
import { Journal } from './application/journal.ts';
import { Knowledge } from './application/knowledge.ts';
import { withNewer } from './application/newest-models.ts';
import { KnowledgeCheckup } from './application/knowledge-checkup.ts';
import { KnowledgeTune } from './application/knowledge-tune.ts';
import { Once } from './application/once.ts';
import { Phone } from './application/phone.ts';
import { Processes } from './application/processes.ts';
import { PullRequests } from './application/pull-requests.ts';
import { Reader } from './application/reader.ts';
import { Placements, type PlacedInput } from './application/placements.ts';
import { Routing } from './application/routing.ts';
import { WorkFolders, type FolderRoot } from './infrastructure/work-folders.ts';
import { FolderSearch } from './application/folder-search.ts';
import { AgentTools } from './application/agent-tools.ts';
import { WorkspaceEntry, type EntryInput } from './application/workspace-entry.ts';
import { archiveList, capabilities, oneSession, snapshot } from './application/read-model.ts';
import type { Runtime } from './application/runtime.ts';
import { RemoteAccess } from './application/remote-access.ts';
import { Scheduler } from './application/scheduler.ts';
import { Schedules } from './application/schedules.ts';
import type { ScheduleInput } from './application/schedules.ts';
import { Secrets } from './application/secrets.ts';
import { sentMessages } from './application/sent-messages.ts';
import { SideChats, isChatId } from './application/side-chats.ts';
import { Sessions } from './application/sessions.ts';
import type { CommandAt, StartSessionInput as BaseStartInput } from './application/sessions.ts';
import { Workspaces } from './application/workspaces.ts';
import { UsageResumer } from './application/usage-resume.ts';
import { Voice } from './application/voice.ts';

export { HttpError };

export interface AppOptions {
  dbPath: string;
  /** Shell-provided folder chooser (the desktop app uses the system's own dialog). */
  pickFolder?: () => Promise<string | null>;
  /** Where folders to work in are looked for (default: where this computer's person keeps theirs). */
  workRoots?: () => FolderRoot[];
  /** Shell-provided "open this page in the default browser" (used for the providers' sign-in pages). */
  openExternal?: (url: string) => void;
  /** Open a file or folder on this computer, or show it in its folder (`reveal`). Tests give their own; by default #host. */
  openPath?: (path: string, reveal: boolean) => void;
  /** Shell-provided: drop the window's own caches (rendered pages, GPU shaders ...). */
  clearShellCache?: () => Promise<void>;
  codex?: CodexStartOptions;
  claude?: ClaudeOptions;
  /** Stand-ins for the real agents (tests: nothing is started, no account is used). */
  adapters?: (sink: ProviderSink) => { claude: ClaudeAdapter; codex: CodexAdapter };
  /** This machine's Tailscale (tests give their own). */
  tailscale?: Tailscale;
  /** The speech recogniser (tests give their own; by default it runs on this machine, see infrastructure/speech.ts). */
  speech?: Speech;
  /** How a schedule's result reaches its webhook (tests give their own; by default an HTTPS POST, infrastructure/webhook.ts). */
  postHook?: (url: string, m: HookMessage) => Promise<void>;
  /** How a script schedule's script is run (tests give their own; by default this app's Node, infrastructure/script-runner.ts). */
  runScript?: RunScript;
  /** How a script's output is written up (tests give their own; by default the chosen provider's helper model). */
  summarizeOutput?: (input: SummaryInput, choice: SideChatModel) => Promise<string | null>;
}

export interface StartSessionInput extends BaseStartInput {
  codex?: CodexStartOptions;
  claude?: ClaudeStartExtras;
}

export class App extends EventEmitter {
  readonly core: ControlCore;
  readonly store: SqliteStore;
  readonly generation: number;
  /** スマホから操作: on/off and who may (application/remote-access.ts). */
  readonly remote: RemoteAccess;
  /** What a phone that was let in can see and do. */
  readonly phone: Phone;
  private readonly rt: Runtime;
  private readonly codex: CodexAdapter;
  private readonly secrets: Secrets;
  private readonly journal: Journal;
  private readonly processes: Processes;
  private readonly scheduler: Scheduler;
  private readonly workspaces: Workspaces;
  private readonly pullRequests: PullRequests;
  private readonly guard: Guard;
  private readonly accounts: Accounts;
  private readonly sessions: Sessions;
  private readonly checker: Checker;
  private readonly reader: Reader;
  private readonly usageResumer: UsageResumer;
  private readonly housekeeping: Housekeeping;
  private readonly chats: SideChats;
  private readonly knowledge: Knowledge;
  private readonly knowledgeTune: KnowledgeTune;
  private readonly knowledgeCheckup: KnowledgeCheckup;
  private readonly voice: Voice;
  private readonly schedules: Schedules;
  private readonly routing: Routing;
  private readonly folderSearch: FolderSearch;
  private readonly entry: WorkspaceEntry;
  /** What the agents can do in Orrery itself (served by interface/mcp). */
  readonly agentTools: AgentTools;
  private readonly placements: Placements;
  private readonly speech: Speech;
  private readonly opts: AppOptions;
  private sampler: NodeJS.Timeout | null = null;

  constructor(opts: AppOptions) {
    super();
    this.opts = opts;
    const home = opts.dbPath === ':memory:' ? join(tmpdir(), 'orrery') : dirname(resolve(opts.dbPath));
    const files = new AttachmentFiles(join(home, 'attachments'));
    this.store = new SqliteStore(opts.dbPath);
    // The runtime is completed in two steps: services need the core, the core needs the change hook, adapters need the sink.
    const rt = { store: this.store, closing: false, notify: () => void this.emit('change') } as Runtime;
    this.rt = rt;
    this.secrets = new Secrets(rt, { protect, unprotect });
    const redact = this.secrets.redact;
    this.core = new ControlCore({ store: this.store, onEvent: () => this.changed(), onPassiveAnswer: (item, answer) => this.reader.deliver(item, answer) });
    (rt as { core: ControlCore }).core = this.core;
    this.journal = new Journal(rt, redact);
    this.guard = new Guard(rt);
    this.remote = new RemoteAccess({ store: this.store, tailscale: opts.tailscale ?? tailscale, notify: () => rt.notify() });
    this.processes = new Processes(rt);
    this.scheduler = new Scheduler(rt, redact);
    this.workspaces = new Workspaces(rt, new Worktrees(home), this.journal, this.processes, redact);
    this.pullRequests = new PullRequests(rt, this.workspaces, pullRequestOf);
    this.accounts = new Accounts(rt, opts.openExternal, (provider, limits) => this.usageResumer.observe(provider, limits));
    this.housekeeping = new Housekeeping(rt, this.journal, files, opts.clearShellCache);
    // Side chats run in one empty folder of their own: no project, nothing of the work's is in reach.
    const chatDir = join(home, 'side-chat');
    mkdirSync(chatDir, { recursive: true });
    this.chats = new SideChats(rt, this.journal, this.secrets.redact, { cwd: chatDir, attachments: files.dir });
    // Advancing the generation retires whatever the previous process left open (see reducer 'core.started').
    this.generation = this.core.start();
    const held = new Held(rt, redact);
    held.reportLost(this.journal);
    setTimeout(() => this.workspaces.retryRemovals(), 3000).unref();

    const made = opts.adapters?.(this.providerSink());
    const claude = made?.claude ?? new ClaudeAdapter(this.providerSink(), opts.claude);
    this.codex = made?.codex ?? new CodexAdapter(this.providerSink(), opts.codex);
    rt.adapters = { codex: this.codex, claude };
    const assistant = new Assistant(rt, claude, { claude, codex: this.codex });
    this.knowledge = new Knowledge(rt, this.journal, assistant, redact);
    this.knowledgeTune = new KnowledgeTune(rt, this.knowledge, assistant, redact);
    this.knowledgeCheckup = new KnowledgeCheckup(rt, { knowledge: this.knowledge, assistant, accounts: this.accounts, redact });
    // Speech is recognised on this machine; its model lives in the data folder, downloaded on first use.
    this.speech = opts.speech ?? new ChosenSpeech(join(home, 'models'), () => rt.notify(), () => rt.core.state.settings.voice.recognizer);
    this.routing = new Routing(rt, assistant);
    this.folderSearch = new FolderSearch(rt, { folders: new WorkFolders(opts.workRoots ?? workRoots), assistant, routing: this.routing });
    this.voice = new Voice(rt, { speech: this.speech, assistant, accounts: this.accounts, routing: this.routing });
    this.entry = new WorkspaceEntry(rt, home);
    this.agentTools = new AgentTools(rt, this.entry, this.journal);
    this.sessions = new Sessions(rt, { tools: this.agentTools, scheduler: this.scheduler, secrets: this.secrets, journal: this.journal, workspaces: this.workspaces, assistant, knowledge: this.knowledge, attachmentsDir: files.dir, guard: this.guard, held });
    this.phone = new Phone(rt, { sessions: this.sessions, journal: this.journal, guard: this.guard, level: () => this.remote.level, once: new Once(this.store), redact, files: { save: (name, data) => files.idOf(this.housekeeping.saveAttachment(name, data).path), find: (id) => files.find(id) }, routing: this.routing, folders: this.folderSearch, entry: this.entry, start: (input, placed) => this.placements.start(input, placed), models: () => this.accounts.listModels('claude', { maxAgeMs: 10 * 60_000 }) });
    this.placements = new Placements(rt, this.sessions, this.journal, (x) => this.routing.learn(x));
    this.usageResumer = new UsageResumer(rt, this.sessions, this.journal, (provider) => this.accounts.refreshLimits(provider));
    this.checker = new Checker(rt, this.sessions, this.secrets, this.journal);
    this.reader = new Reader(rt, this.sessions, this.secrets, this.journal, assistant);
    this.schedules = new Schedules(rt, {
      sessions: this.sessions,
      secrets: this.secrets,
      journal: this.journal,
      post: opts.postHook ?? postHook,
      runScript: opts.runScript ?? runScript,
      summarize: opts.summarizeOutput ?? ((input, choice) => assistant.summarizeOutput(input, choice)),
      scriptDir: join(home, 'schedule-scripts'),
    });

    this.sampler = setInterval(() => {
      this.processes.sampleAll();
      this.scheduler.pump(); // free memory may have changed
      this.usageResumer.tick();
      this.schedules.tick();
      void this.pullRequests.tick();
    }, 5000);
    this.sampler.unref();
    this.accounts.watch();
  }

  /** What a provider adapter may tell us. Everything it reports is redacted before it is stored or shown. */
  private providerSink(): ProviderSink {
    const { rt } = this;
    const redact = this.secrets.redact;
    const chats = () => this.chats;
    return {
      sessionUpdate: (id, patch) => {
        if (rt.closing) return;
        if (isChatId(id)) return chats().update(id, patch);
        const clean = { ...patch };
        if (typeof clean.lastText === 'string') clean.lastText = redact(clean.lastText);
        if (typeof clean.error === 'string') {
          clean.error = redact(clean.error);
          const s = this.core.state.sessions.get(id);
          if (s && /log ?in|logged out|unauthor|401|auth/i.test(clean.error)) void this.accounts.refresh(s.provider);
        }
        this.core.sessionUpdate(id, clean);
      },
      attentionOpen: (input) => {
        if (rt.closing) throw new Error('control room is shutting down');
        if (isChatId(input.sessionId)) return chats().refuse(input);
        return this.core.attentionOpen({
          ...input,
          summary: redact(input.summary),
          // A question often points back at what was just written ("is this approach OK?"): keep it with the question.
          // The transcript is redacted when written; redacted again here like every other text that enters the core.
          context: input.type === 'user_question' ? redact(input.context ?? this.store.turnReplies(input.sessionId, 6000)) || null : input.context && redact(input.context),
          approval: input.approval ? { ...input.approval, subject: input.approval.subject === null ? null : redact(input.approval.subject) } : input.approval,
        });
      },
      attentionAcknowledged: (id, req, ev) => void (rt.closing || isChatId(id) || this.core.attentionAcknowledged(id, req, ev)),
      attentionWithdrawn: (id, req, reason) => void (rt.closing || isChatId(id) || this.core.attentionWithdrawn(id, req, reason)),
      saveRaw: (sessionId, body) => (rt.closing ? '' : this.store.saveRaw(sessionId, JSON.parse(redact(JSON.stringify(body ?? null))))),
      transcript: (sessionId, entry) => (isChatId(sessionId) ? chats().transcript(sessionId, entry.role, entry.text) : this.journal.write(sessionId, entry.role, entry.text)),
      usage: (sessionId, u) => {
        const chatProvider = isChatId(sessionId) ? chats().providerOf(sessionId) : null;
        if (chatProvider) {
          if (rt.closing) return;
          this.store.addUsage(sessionId, chatProvider, u);
          this.accounts.usageMoved(chatProvider);
          return rt.notify();
        }
        const s = this.core.state.sessions.get(sessionId);
        if (rt.closing || !s) return;
        this.store.addUsage(sessionId, s.provider, u);
        this.accounts.usageMoved(s.provider);
        rt.notify();
      },
      usageLimits: (provider, limits) => this.usageResumer.observe(provider, limits),
      usageBlocked: (sessionId) => this.usageResumer.blocked(sessionId),
      processSpawned: (owner, pid) => this.processes.own(owner.sessionId ?? `shared:${owner.provider}`, pid),
    };
  }

  private changed(): void {
    this.emit('change');
    if (this.rt.closing) return;
    // Supervisors react to every state change, after the current event has been fully applied.
    queueMicrotask(() => {
      if (this.rt.closing) return;
      this.sessions.flushDeferred();
      this.scheduler.pump();
      this.checker.onChange();
      this.reader.onChange();
      this.schedules.onChange();
    });
  }

  // ---- use cases, as the interface layer calls them ---------------------------------------------

  refreshAuth(provider: ProviderId) { return this.accounts.refresh(provider); }
  startLogin(provider: ProviderId) { return this.accounts.startLogin(provider); }
  usageSummary() { return this.accounts.usageSummary(); }
  /** The same list for the screen, older models naming what replaced them. */
  async modelChoices(provider: ProviderId, opts?: { fresh?: boolean; maxAgeMs?: number }) { return withNewer(await this.accounts.listModels(provider, opts)); }
  listModels(provider: ProviderId, opts?: { fresh?: boolean; maxAgeMs?: number }) { return this.accounts.listModels(provider, opts); }

  addProject(path: string, name?: string) { return this.enterWorkspace({ path, name }); }
  enterWorkspace(input: EntryInput) { return this.entry.add(input).projectId; }
  renameProject(projectId: string, name: string) { return this.sessions.renameProject(projectId, name); }
  setProjectOptions(projectId: string, options: { useWorktree?: unknown; preamble?: unknown; approvalMode?: unknown; captureKnowledge?: unknown; description?: unknown; aliases?: unknown }) { return this.sessions.setProjectOptions(projectId, options); }
  /** New work from a request: which schedule a piece of work belongs to is never taken from outside. */
  startSession(input: StartSessionInput & { placed?: PlacedInput }) {
    const { scheduleId: _, placed, ...rest } = input ?? ({} as StartSessionInput & { placed?: PlacedInput });
    return this.placements.start(rest, placed);
  }
  routeRequest(input: { text?: unknown }) { return this.routing.route(input); }
  suggestPlaces(input: { text?: unknown; shown?: unknown }) { return this.routing.suggest(input); }
  namedFolder(input: { text?: unknown }) { return this.folderSearch.named(input); }
  searchFolders(input: { text?: unknown }) { return this.folderSearch.search(input); }
  learnPlace(input: Parameters<Routing['learn']>[0]) { return this.routing.learn(input); }
  forgetAlias(projectId: string, alias: unknown) { return this.routing.forget(projectId, alias); }
  moveSession(sessionId: string, projectId: string) { return this.placements.move(sessionId, projectId); }
  sendMessage(sessionId: string, text: string, options: { effort?: unknown } = {}) { return this.sessions.send(sessionId, text, options); }
  sentMessages(sessionId: string) { return sentMessages(this.store, sessionId); }
  cancelDeferred(sessionId: string) { return this.sessions.cancelDeferred(sessionId); }
  interrupt(sessionId: string) { return this.sessions.interrupt(sessionId); }
  stop(sessionId: string) { return this.sessions.stop(sessionId); }
  finishWaiting(sessionId: string) { return this.sessions.finishWaiting(sessionId); }
  markSeen(sessionId: string) { return this.sessions.markSeen(sessionId); }
  rename(sessionId: string, title: string) { return this.sessions.rename(sessionId, title); }
  /** The human says what the work is: research to read as it was written, or work the agent does by itself. */
  setTaskKind(sessionId: string, kind: unknown) { return this.reader.setKind(sessionId, kind); }
  setArchived(sessionId: string, archived: boolean) { return this.sessions.setArchived(sessionId, archived); }
  setAccepted(sessionId: string, accepted: boolean) { return this.sessions.setAccepted(sessionId, accepted); }
  setStepDone(sessionId: string, index: number, done: boolean) { return this.sessions.setStepDone(sessionId, index, done); }
  runForHuman(sessionId: string, command: string, runId?: string, dir?: string, at?: CommandAt) { return this.sessions.runForHuman(sessionId, command, runId, dir, at); }
  commandDir(sessionId: string, command: string, at?: CommandAt) { return this.sessions.commandDir(sessionId, command, at); }
  answer(itemId: string, answer: AttentionAnswer) { return this.sessions.answer(itemId, answer); }
  /** Work steered from the phone goes back to its own approval setting: only the human at this PC decides that. */
  endGuard(sessionId: string) {
    if (!this.core.state.sessions.has(sessionId)) throw new HttpError(404, '該当するセッションがありません');
    this.guard.set(sessionId, null);
  }
  setSettings(patch: Partial<Settings>) { return this.sessions.setSettings(patch); }
  runCheck(sessionId: string) { return this.checker.run(sessionId); }

  setKnowledgeDomain(input: { id?: unknown; name?: unknown; description?: unknown; always?: unknown }) { return this.knowledge.setDomain(input); }
  removeKnowledgeDomain(domainId: string) { return this.knowledge.removeDomain(domainId); }
  addKnowledgeEntry(input: { domainId?: unknown; text?: unknown; scope?: unknown }) { return this.knowledge.addEntry(input); }
  updateKnowledgeEntry(entryId: string, patch: { text?: unknown; domainId?: unknown; scope?: unknown }) { return this.knowledge.updateEntry(entryId, patch); }
  removeKnowledgeEntry(entryId: string) { return this.knowledge.removeEntry(entryId); }
  markKnowledgeSeen() { return this.knowledge.markSeen(); }
  sendKnowledgeTune(text: unknown) { return this.knowledgeTune.send(text); }
  /** こだわり診断: propose what to change for today's models; only what the human approves is written. */
  startCheckup(ai: unknown) { return this.knowledgeCheckup.start(ai); }
  cancelCheckup() { return this.knowledgeCheckup.cancel(); }
  lookCheckup() { return this.knowledgeCheckup.look(); }
  applyCheckup(ids: unknown) { return this.knowledgeCheckup.apply(ids); }
  skipCheckup(id: unknown, skipped: boolean) { return this.knowledgeCheckup.skip(id, skipped); }
  undoCheckup(id: unknown) { return this.knowledgeCheckup.undo(id); }
  cleanup(sessionId: string) { return this.processes.cleanup(sessionId); }

  prepareVoice(input: { id?: unknown; replyTo?: unknown; lastProjectId?: unknown; usual?: unknown; dictate?: unknown } = {}) { return this.voice.prepare(input); }
  hearVoice(id: unknown, recording: unknown, end: boolean, wait?: number) { return this.voice.hear(id, recording, end, wait); }
  settledVoice(id: unknown) { return this.voice.settled(id); }
  transcribeVoice(recording: unknown) { return this.voice.transcribe(recording); }
  planVoice(input: { text?: unknown; lastProjectId?: unknown; usual?: unknown }) { return this.voice.plan(input); }
  tidyVoice(input: { text?: unknown; sessionId?: unknown }) { return this.voice.tidy(input); }

  startChat(input: { provider: unknown; model?: unknown; effort?: unknown; prompt: unknown }) { return this.chats.start(input); }
  sendChat(chatId: string, text: string) { return this.chats.send(chatId, text); }
  setChatChoice(chatId: string, choice: { provider: unknown; model?: unknown; effort?: unknown }) { return this.chats.setChoice(chatId, choice); }
  interruptChat(chatId: string) { return this.chats.interrupt(chatId); }
  closeChat(chatId: string) { return this.chats.close(chatId); }

  saveSchedule(input: ScheduleInput) { return this.schedules.save(input ?? {}); }
  removeSchedule(id: string) { return this.schedules.remove(id); }
  runSchedule(id: string) { return this.schedules.runNow(id); }
  testScheduleHook(input: { id?: unknown; url?: unknown }) { return this.schedules.testHook(input ?? {}); }

  listEnv(projectId: string) { return this.secrets.list(projectId); }
  setEnv(projectId: string, name: string, value: string) { return this.secrets.set(projectId, name, value); }
  deleteEnv(projectId: string, name: string) { return this.secrets.delete(projectId, name); }
  revealEnv(projectId: string, name: string) { return this.secrets.reveal(projectId, name); }

  storage() { return this.housekeeping.storage(); }
  purge(olderThanDays: number) { return this.housekeeping.purge(olderThanDays); }
  saveAttachment(name: string, data: Buffer) { return this.housekeeping.saveAttachment(name, data); }

  /** Native folder chooser, so the human does not have to type an absolute path. Resolves null if cancelled. */
  pickFolder(): Promise<string | null> {
    if (this.opts.pickFolder) return this.opts.pickFolder();
    return pickFolderDialog().catch(() => {
      throw new HttpError(500, 'フォルダ選択ダイアログを開けませんでした。パスを直接入力してください');
    });
  }

  /**
   * Open a file or folder an agent named. A relative path is found from the folder of the work it was written in
   * (`sessionId`); what would run when opened is only shown in its folder (application/open-path.ts).
   */
  openPath(path: string, sessionId: string | null): { how: 'open' | 'reveal' } {
    const cwd = sessionId ? this.core.state.sessions.get(sessionId)?.cwd ?? null : null;
    const target = openTarget(path, cwd);
    (this.opts.openPath ?? openPathOnHost)(target.path, target.how === 'reveal');
    return { how: target.how };
  }

  capabilities() { return capabilities(this.rt); }

  /** The one document the UI is sent. `history: false` leaves out what was put away and settled (see read-model.ts). */
  snapshot(opts?: { history?: boolean }) { return snapshot(this.rt, this.readDeps(), opts); }
  /** The work that was put away, as rows; and one piece of work in full. */
  archive() { return archiveList(this.rt); }
  session(id: string) { return oneSession(this.rt, this.readDeps(), id); }
  private readDeps() {
    return { scheduler: this.scheduler, processes: this.processes, workspaces: this.workspaces, journal: this.journal, sessions: this.sessions, chats: this.chats, knowledgeTune: this.knowledgeTune, knowledgeCheckup: this.knowledgeCheckup, voice: this.voice, accounts: this.accounts, secrets: this.secrets, pullRequests: this.pullRequests, schedules: this.schedules, placements: this.placements, guard: this.guard, remote: this.remote };
  }

  async shutdown(opts: { archiveCodexThreads?: boolean } = {}): Promise<void> {
    this.remote.end();
    if (this.sampler) clearInterval(this.sampler);
    this.accounts.stop();
    this.speech.close();
    if (opts.archiveCodexThreads) for (const s of this.core.state.sessions.values()) if (s.provider === 'codex') await this.codex.archive(s.id);
    this.rt.closing = true;
    await this.rt.adapters.claude.shutdown();
    await this.rt.adapters.codex.shutdown();
    this.processes.closeAll();
    this.store.close();
  }
}
