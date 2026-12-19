#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { npubEncode } from 'nostr-tools/nip19';
import {
  changeSuppression,
  MemoryStore,
  memoryCategory,
  type Boundary,
} from './memory/store.js';
import { initOnboarding, initProfiles, Onboarding } from './onboarding.js';
import { allow } from './policy.js';
import { Audit } from './audit.js';
import type { Channel } from './channel.js';
import { categories, stores } from './records.js';
import { overview } from './overview.js';
import {
  addItems,
  checklistView,
  editItem,
  Journal,
  RecordStore,
  storeName,
} from './stores.js';
import type { openRuntime } from './pi/runtime.js';
import { configuredModel, identityModel, namedModel } from './models.js';
import { human, operator } from './operator.js';
import { FileCredentialStore } from './auth.js';
import {
  calendarWeekdays,
  Reminders,
  reminderReceipts,
  tickReminders,
  wallClock,
  type Clock,
  type TickBoundary,
} from './reminders.js';
import {
  folder,
  lockWorkspace,
  object,
  publish,
  refuse,
  Refusal,
  stat,
  uuid,
  Workspace,
} from './workspace.js';

const reminderUsage =
  'reminder add (at TIMESTAMP | before EVENT_AT MINUTES | every SECONDS | calendar HH:MM daily|weekdays|mon,wed,...) TITLE BODY | list | show ID | pause ID | resume ID | cancel ID | receipts';

const usage = `HermitCrab

Usage: hc [--workspace PATH] [--identity ID] COMMAND [args]
Default workspace: ~/.hermitcrab. Default identity: owner.

Talk
  setup [--nostr] [--telegram]    configure a single-owner workspace, model and DMs
  --version                       print the installed build stamp
  settings                       change chat model, connections and Sleep
  init [--empty]                  create a workspace and owner identity
  chat [SESSION_REF] [--model NAME]
                                  terminal chat through the local gateway
  session list|show REF|search TEXT|new [MODEL | PROVIDER MODEL]|reset REF|export REF|failure SUBMISSION_REF
  turn PROVIDER MODEL REQUEST PROMPT
  resume PROVIDER MODEL SUBMISSION

Memory
  save CATEGORY TITLE BODY        save a fact, decision, goal, task or reflection
  recall QUERY [CATEGORY]         search saved memory
  show ID                         show one record by ID
  whats-left                      show outstanding work
  index rebuild                   regenerate Index.md for this identity
  status ID VALUE                 change a record lifecycle status
  correct ID REVISION BODY [--due VALUE] [--priority p1|p2|p3]
                                  revise a record body and task scheduling metadata
  revisions ID                    inspect a record's revision history
  undo ID [VERSION]               restore an earlier record version
  forget ID                       hide a record from prompts and recall
  restore ID                      bring back a forgotten record
  memory review|archive|recover   inspect proposals, archive stale records or recover merges
  list [CATEGORY]                 list saved records by category
  store STORE list|show ID|save TITLE BODY [--collection NAME]|remove ID
                                  open a knowledge, people, lists, projects, reminders or scratchpads record
  ingest URL                      keep readable URL knowledge with provenance
  backup create PATH [--encrypt]  full operational clone with optional passphrase encryption
  backup restore PATH             restore into an empty directory
  journal list|show|append        reminder add|list|show|pause|resume|cancel|receipts

Operate
  status                          runtime diagnostic (use --json to script)
  doctor                          actionable checks; no secrets, no paid calls
  model list|show NAME|add NAME PROVIDER MODEL [--default]|remove NAME
        set-default NAME|--clear|test NAME
  provider list|models PROVIDER|login PROVIDER [--oauth|--api-key]|logout PROVIDER
  config show | config set KEY VALUE
  channels status|npub            audit list [--limit N]
  users list|status SLUG|add SLUG|suspend SLUG|resume SLUG|archive SLUG|restore SLUG|model SLUG NAME|hosted SLUG MODEL|off
  profile show [TARGET]|review [TARGET]|name NAME [STYLE]|correct TARGET ID REVISION BULLET|reject|forget|restore
  onboarding status|pause|resume|complete|reset

Runtime
  gateway | serve                 start the gateway (local terminal + remote bindings)
  gateway start|status|stop|receipts    tick
  archive export|import           approve ACTION ARGS | purge ...

Output is human-readable; pass --json for scripting.
Pass --help after a command, for example: hermitcrab model add --help.`;

const commandHelp = new Map(
  Object.entries({
    settings:
      'settings\n  Change chat model, add a connection, sign in, or configure Sleep. Existing conversations keep their model.',
    version:
      '--version\n  Print the installed build stamp. --json adds package version and build fields.',
    setup:
      'setup [--nostr] [--telegram]\n  Configure a single-owner workspace and model. --nostr provisions an assistant key and binds your public key. --telegram authenticates your bot, saves its token privately and binds your numeric user ID. Stop the gateway before channel setup.',
    init: 'init [--empty]\n  Initialize a workspace in an empty directory.',
    chat: 'chat [SESSION_REF] [--model NAME]\n  Start a fresh chat with the default model. Pass SESSION_REF to resume a previous conversation. Piped input sends one turn; /help lists chat commands.',
    model:
      'model list | show NAME | add NAME PROVIDER MODEL [--default] | tune NAME SETTING VALUE | remove NAME | set-default NAME|--clear | test NAME',
    'model add':
      'model add NAME PROVIDER MODEL [--default]\n  Register a short name for an exact model ID from provider models PROVIDER. --default selects it for new sessions. Hosted models also need provider login (or an environment credential) and config set hosted PROVIDER/MODEL.',
    'model tune':
      'model tune NAME reasoning-effort|output-tokens VALUE|--clear\n  Set a supported reasoning level or the total reply token ceiling. Applies to interactive turns using that provider and model ID. Use --clear to restore the default.',
    'model set-default':
      'model set-default NAME|--clear\n  Set or clear the workspace default. An identity override wins, and existing sessions keep their model.',
    'model test':
      'model test NAME\n  Check configuration and credentials without sending a model request. Use doctor to check consent for the selected model.',
    provider:
      'provider list | models PROVIDER | login PROVIDER [--oauth|--api-key] | logout PROVIDER\n  Register a model separately with model add; login only configures credentials.',
    'provider models':
      'provider models PROVIDER\n  List exact model IDs for a provider. Run provider list for provider IDs.',
    'provider login':
      'provider login PROVIDER [--oauth|--api-key]\n  Defaults to OAuth at an interactive terminal if available. Headless --api-key reads HERMITCRAB_<PROVIDER>_API_KEY (uppercase, hyphens become underscores) or one key line from stdin. This does not select a model or grant consent to send it conversation data.',
    config:
      'config show | set timezone TZ|--clear | set default-model NAME|--clear | set hosted PROVIDER/MODEL|off | set background.sleep NAME|--default|--off [--yes] | set interactive-max-turns N|--clear',
    'config set':
      'config set timezone TZ|--clear\n  config set default-model NAME|--clear\n  config set hosted PROVIDER/MODEL|off\n  config set background.sleep NAME|--default|--off [--yes]\n  config set interactive-max-turns N|--clear\n  Sleep is off for every fresh identity. NAME pins a registry model, --default follows the effective chat model, and --off disables the single daily Sleep pass. Sleep sends combined settled chat, tool failures and relevant notes to its model. A hosted Sleep target prompts with a separate combined-evidence and cost disclosure and numbered choices (1. Yes, 2. No; default No), adds the model to hosted consent only on 1, and refuses unchanged on No or Enter; non-interactive runs require --yes, which prints the disclosure and proceeds. Include the provider even if the model ID itself contains a slash (for example openrouter/openrouter/free). config set hosted grants chat data access or, with off, revokes all hosted consent. interactive-max-turns sets the tool rounds a user-initiated turn may take (default 20) for coding or longer tasks; --clear restores 20. Scheduled and maintenance work keep their own budgets.',
    doctor:
      'doctor\n  Check selected model, credentials, consent and workspace readiness without a model request.',
    gateway:
      'gateway [start|status|stop|receipts]\n  Run in the foreground with no arguments, or use start to detach.',
    serve: 'serve\n  Run the gateway in the foreground.',
    channels:
      'channels status | npub\n  Show channel configuration and delivery counts, or print the configured assistant npub for your Nostr client.',
    'channels npub':
      'channels npub\n  Print only the configured assistant npub. Use --json for {"npub":"npub1..."}. No secret key or relay connection is needed. Run setup --nostr first.',
    status:
      'status [ID VALUE]\n  Show runtime diagnostics, or update the lifecycle status of a record.',
    session:
      'session list | show REF | search TEXT | export REF | reset REF | new [NAME | PROVIDER MODEL]\n  session failure SUBMISSION_REF   Redacted model failure; available after restart.\n  session turn REF PROVIDER MODEL REQUEST_ID PROMPT | resume REF PROVIDER MODEL SUBMISSION_ID',
    turn: 'turn PROVIDER MODEL REQUEST_ID PROMPT',
    resume: 'resume PROVIDER MODEL SUBMISSION_ID',
    history: 'history\n  Show entries in the root conversation.',
    save: 'save CATEGORY TITLE BODY [--due VALUE] [--priority p1|p2|p3] [--related ID]... [--related-goal ID]',
    index:
      'index rebuild\n  Regenerate Index.md from the current identity memory.',
    recall:
      'recall QUERY [CATEGORY]\n  Recall searches memory records only; use hc store STORE list for knowledge, people, lists, projects, reminders and scratchpads.',
    show: 'show ID',
    'whats-left': 'whats-left\n  Show the outstanding work overview.',
    correct: 'correct ID REVISION BODY [--due VALUE] [--priority p1|p2|p3]',
    revisions: 'revisions ID',
    undo: 'undo ID [VERSION]',
    forget: 'forget ID',
    restore: 'restore ID',
    memory: 'memory review | archive | recover',
    list: 'list [CATEGORY]\n  list add REF ITEM | show REF | check REF ITEM | uncheck REF ITEM | remove REF ITEM | undo REF [VERSION]',
    store:
      'store STORE list | show ID | save TITLE BODY [--collection NAME] | remove ID\n  Knowledge is a library with articles, books, docs and notes collections; the folder mirrors the frontmatter field. Everyday stores are separate from hc recall; list or inspect them here.',
    ingest: 'ingest URL\n  Keep readable URL content and its source.',
    backup:
      'backup create PATH [--encrypt] | restore PATH\n  Make a private operational clone or restore one into an empty directory.',
    archive: 'archive export PATH | import PATH [APPROVAL]',
    journal: 'journal list | show [YYYY-MM-DD] | append TEXT',
    reminder: reminderUsage,
    audit: 'audit list [--limit N]',
    users:
      'users list | status SLUG | add SLUG | suspend SLUG | resume SLUG | archive SLUG | restore SLUG | model SLUG NAME|--clear | hosted SLUG MODEL|off',
    profile:
      'profile show [TARGET] | review [TARGET] | name NAME [STYLE] | correct TARGET ID REVISION BULLET | reject|forget|restore TARGET ID REVISION',
    onboarding: 'onboarding status | pause | resume | complete | reset',
    tick: 'tick\n  Process due reminders and one Sleep pass when idle and within its daily budget.',
    approve:
      'approve ACTION ARGS\n  Issue a local owner approval for the exact effect. Actions: purge, import, shell-effect.',
    purge: 'purge CATEGORY_OR_STORE ID APPROVAL',
  }),
);

async function chat(
  ws: Workspace,
  options: { ref?: string; model?: string } = {},
) {
  const { connectLocal, ensureGateway } = await import('./local-client.js');
  await ensureGateway(ws);
  const connection = await connectLocal(ws);
  try {
    if (!options.ref) {
      const created = await connection.command(
        'new',
        options.model ? [options.model] : [],
      );
      if (typeof created.session !== 'string')
        refuse('gateway did not create a conversation');
      options = { ...options, ref: created.session };
    }
    // ponytail: the TUI stack is the heaviest import in the CLI; only an
    // interactive turn pays for it.
    const { interactiveChat, pipedChat } = await import('./terminal.js');
    return process.stdin.isTTY
      ? await interactiveChat(connection, {
          ...options,
          historyFile: join(ws.state, 'history', 'chat'),
        })
      : await pipedChat(connection, options);
  } catch (error) {
    refuse(error instanceof Error ? error.message : 'local request failed');
  } finally {
    connection.close();
  }
}

// A missing or model-less workspace is a first run; a malformed selection is
// still an error, so only construction is tolerated here.
const storedModel = (root: string, identity: string) => {
  if (!existsSync(join(root, 'workspace.json'))) return undefined;
  const ws = new Workspace(root, identity);
  return identityModel(ws).ref;
};

// Read-only commands never take the writer lease, so an idle gateway cannot
// block inspecting facts, sessions or diagnostics. Mutations still serialize.
export function isReadOnly(command: string, args: string[]) {
  if (['doctor', 'audit', 'channels', 'provider', 'help'].includes(command))
    return true;
  if (command === 'memory') return args.length === 1 && args[0] === 'review';
  if (command === 'status') return args.length === 0;
  if (command === 'config') return args[0] === 'show';
  if (command === 'model')
    return ['list', 'show', 'test'].includes(args[0] ?? '');
  if (command === 'users') return ['list', 'status'].includes(args[0] ?? '');
  if (command === 'profile')
    return ['show', 'review'].includes(args[0] ?? 'show');
  if (command === 'onboarding') return args[0] === 'status';
  if (command === 'session')
    return ['list', 'show', 'search', 'export', 'failure'].includes(
      args[0] ?? '',
    );
  if (command === 'reminder')
    return ['list', 'show', 'receipts'].includes(args[0] ?? '');
  if (command === 'store') return ['list', 'show'].includes(args[1] ?? '');
  if (command === 'journal') return ['list', 'show'].includes(args[0] ?? '');
  if (command === 'show') return args.length === 1;
  if (command === 'revisions') return args.length === 1;
  if (command === 'recall')
    return args.length === 1 || (args.length === 2 && Boolean(args[1]));
  if (command === 'whats-left') return args.length === 0;
  if (command === 'list')
    return (
      args.length === 0 ||
      !['add', 'check', 'uncheck', 'remove', 'undo'].includes(args[0] ?? '')
    );
  if (command === 'history') return true;
  if (command === 'chat') return true;
  if (command === 'gateway')
    return ['receipts', 'start', 'status', 'stop'].includes(args[0] ?? '');
  return false;
}

async function stopGateway(ws: Workspace) {
  const { connectGateway, gatewayState } = await import('./local-client.js');
  const connection = await connectGateway(ws);
  if (!connection) refuse('no local gateway is running');
  let state;
  try {
    state = await gatewayState(ws, connection);
    if (!state.running) refuse('no local gateway is running');
    await connection.command('gateway-stop', [String(state.pid)]);
  } finally {
    connection.close();
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!existsSync(state.socket)) return { status: 'stopped', pid: state.pid };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  refuse('gateway did not stop in time');
}

export async function main(
  argv = process.argv.slice(2),
  boundary?: Boundary,
  clock: Clock = wallClock,
  tickBoundary?: TickBoundary,
) {
  let command: string | undefined;
  let identity: string | undefined;
  // Set when a bare `hc` chose setup: a terminal continues into the first chat.
  let firstRun = false;
  let audit: Audit | undefined;
  try {
    const topic = [...argv];
    let json = false;
    let workspaceArg: string | undefined;
    let identityArg: string | undefined;
    while (topic.length) {
      const token = topic[0];
      if (token === '--json') {
        json = true;
        topic.shift();
        continue;
      }
      if (token === '--workspace' || token === '--identity') {
        const [flag, value] = topic.splice(0, 2);
        if (!value || value.startsWith('--'))
          refuse(`missing value for ${flag}`);
        if (flag === '--workspace') {
          if (workspaceArg !== undefined) refuse('duplicate --workspace');
          workspaceArg = value;
        } else {
          if (identityArg !== undefined) refuse('duplicate --identity');
          identityArg = value;
        }
        continue;
      }
      if (token === '--') {
        topic.shift();
        break;
      }
      break;
    }
    // `--json` is recognized anywhere before an explicit `--`; everything after
    // that marker is a literal operand, including a payload named `--json`.
    for (let i = 1; i < topic.length;) {
      if (topic[i] === '--') {
        topic.splice(i, 1);
        break;
      }
      if (topic[i] === '--json') {
        json = true;
        topic.splice(i, 1);
      } else i++;
    }
    const aliasIndex = topic[0] === 'help' ? 1 : 0;
    if (topic[aliasIndex] === 'login')
      topic.splice(aliasIndex, 1, 'provider', 'login');
    const helpFlag = ['--help', '-h'].includes(topic.at(-1) ?? '');
    const helpTopic = topic[0] === 'help' ? topic.slice(1) : topic.slice(0, -1);
    const commandGroup =
      /^(model|provider|config|session|memory|list|store|backup|archive|journal|reminder|audit|users|profile|onboarding|gateway|channels|approve)$/u;
    // A bare `hc` is the first thing someone types: set up a fresh home, then
    // talk. A configured workspace goes straight to chat.
    if (!topic.length) {
      const bareRoot =
        workspaceArg ?? join(realpathSync(homedir()), '.hermitcrab');
      const configured = Boolean(storedModel(bareRoot, identityArg ?? 'owner'));
      firstRun = !configured;
      topic.push(configured ? 'chat' : 'setup');
    }
    if (
      topic[0] === '--version' ||
      topic[0] === '-v' ||
      topic[0] === 'version'
    ) {
      if (topic.length !== 1) refuse('usage: hc --version');
      const raw = readFileSync(
        new URL('./build.json', import.meta.url),
        'utf8',
      );
      const build = JSON.parse(raw);
      if (typeof build !== 'string' || !build.trim())
        refuse('installed build stamp is missing');
      const pkg = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
      );
      console.log(
        json
          ? JSON.stringify({
              version: typeof pkg.version === 'string' ? pkg.version : null,
              build,
            })
          : build,
      );
      return 0;
    }
    if (
      topic[0] === 'help' ||
      (helpFlag &&
        (topic.length <= 2 ||
          (topic.length === 3 && commandGroup.test(topic[0])) ||
          (topic.length === 4 && topic[0] === 'config' && topic[1] === 'set')))
    ) {
      const help =
        commandHelp.get(helpTopic.join(' ')) ??
        commandHelp.get(helpTopic.slice(0, 2).join(' ')) ??
        commandHelp.get(helpTopic[0] ?? '');
      if (helpTopic.length && !help) refuse('unknown help topic; run help');
      console.log(
        help ? `Usage: hc [--workspace PATH] [--identity ID] ${help}` : usage,
      );
      return 0;
    }
    const [selected, ...args] = topic;
    const path = workspaceArg ?? join(realpathSync(homedir()), '.hermitcrab');
    const slug = identityArg ?? 'owner';
    command = selected;
    identity = slug;
    // `hc chat` in a home with no model walks through setup instead of
    // refusing, so the first conversation is the setup's reward.
    if (command === 'chat' && !args.length && !storedModel(path, slug)) {
      command = 'setup';
      firstRun = true;
    }
    if (command === 'setup' || command === 'init') {
      const options =
        command === 'setup' ? ['--nostr', '--telegram'] : ['--empty'];
      if (
        args.some((arg) => !options.includes(arg)) ||
        new Set(args).size !== args.length ||
        !/^[a-z][a-z0-9_]{0,31}$/.test(slug)
      )
        refuse(
          `usage: ${command} ${options.map((option) => `[${option}]`).join(' ')} with a valid identity slug`,
        );
      if (workspaceArg === undefined && !stat(path)) folder(path, true);
    }
    if (workspaceArg === undefined && !stat(path))
      refuse('no default workspace at ~/.hermitcrab; run setup');
    if (command === 'approve' && args[0] === 'shell-effect') {
      const resolved = resolve(path);
      if (!stat(resolved))
        refuse(
          'workspace path does not exist; check the path or run hc setup for a new workspace',
        );
      if (!stat(resolved)?.isDirectory() || realpathSync(resolved) !== resolved)
        refuse('invalid workspace path');
      const ws = new Workspace(resolved, slug);
      ws.authorize();
      allow(ws, 'admin');
      const { connectGateway } = await import('./local-client.js');
      const connection = await connectGateway(ws);
      if (connection) {
        try {
          const approval = await connection.command(
            'approve-shell',
            args.slice(1),
          );
          console.log(JSON.stringify(approval.value));
          return 0;
        } catch (error) {
          refuse(
            error instanceof Error ? error.message : 'shell approval failed',
          );
        } finally {
          connection.close();
        }
      }
    }
    // Model/config edits take their short settings lease in mutateWorkspace,
    // independently of the gateway's long-lived runtime lease.
    const settingsOnly =
      command === 'settings' ||
      command === 'model' ||
      command === 'config' ||
      // A first run set up its own short leases, then hands off to chat, which
      // must not fight the gateway for the writer lease.
      firstRun;
    let lock: ReturnType<typeof lockWorkspace> | undefined;
    if (!isReadOnly(selected, args) && !settingsOnly) {
      try {
        lock = lockWorkspace(path);
      } catch (error) {
        if (
          !(error instanceof Refusal) ||
          error.code !== 'writer_busy' ||
          !(
            ((command === 'forget' || command === 'restore') &&
              args.length === 1) ||
            (command === 'memory' &&
              args.length === 1 &&
              ['archive', 'recover'].includes(args[0]!))
          )
        )
          throw error;
        const ws = new Workspace(resolve(path), slug);
        allow(ws, 'admin');
        const { connectGateway, gatewayState } =
          await import('./local-client.js');
        const connection = await connectGateway(ws);
        if (!connection) throw error;
        try {
          await gatewayState(ws, connection);
          const { value } = await connection.command(command, args);
          console.log(
            json ? JSON.stringify(value) : human(command, args, value),
          );
          return 0;
        } catch (failure) {
          refuse(
            failure instanceof Error
              ? failure.message
              : 'local memory change failed',
          );
        } finally {
          connection.close();
        }
      }
    }
    const rootPath = lock
      ? lock.root
      : (() => {
          const resolved = resolve(path);
          if (!stat(resolved))
            refuse(
              'workspace path does not exist; check the path or run hc setup for a new workspace',
            );
          if (
            !stat(resolved)?.isDirectory() ||
            realpathSync(resolved) !== resolved
          )
            refuse('invalid workspace path');
          return resolved;
        })();
    let turnRuntime: Awaited<ReturnType<typeof openRuntime>> | undefined;
    try {
      if (command === 'backup' && args[0] === 'restore' && args.length === 2) {
        const { restoreBackup } = await import('./backup.js');
        console.log(
          JSON.stringify(await restoreBackup(rootPath, args[1], slug)),
        );
        return 0;
      }
      if (
        command === 'init' ||
        (command === 'setup' && !stat(join(rootPath, 'workspace.json')))
      ) {
        if (readdirSync(rootPath).length)
          refuse(
            'init requires an empty directory; use --workspace PATH to keep existing data untouched',
          );
        const root = folder(
          join(folder(join(rootPath, 'identities'), true), slug),
          true,
        );
        const empty = command === 'init' && args[0] === '--empty';
        if (!empty) {
          const memory = folder(join(root, 'memory'), true);
          for (const category of categories)
            folder(join(memory, category), true);
          initProfiles(root);
        }
        initOnboarding(
          folder(
            join(
              folder(
                join(folder(join(rootPath, 'system'), true), 'hermitcrab'),
                true,
              ),
              slug,
            ),
            true,
          ),
          clock(),
        );
        const id = randomUUID();
        publish(
          join(rootPath, 'workspace.json'),
          JSON.stringify(
            {
              version: 2,
              disposable: true,
              id,
              owner: slug,
              identities: {
                [slug]: {
                  active: true,
                  hosted: { enabled: false, models: [] },
                },
              },
            },
            null,
            2,
          ) + '\n',
          true,
        );
        if (command === 'init') {
          console.log(
            JSON.stringify({ status: 'initialized', id, identity: slug }),
          );
          return 0;
        }
      }
      const ws = new Workspace(rootPath, slug);
      const trail = new Audit(join(ws.system, 'audit'));
      audit = trail;
      const store = new MemoryStore(
        ws,
        boundary,
        undefined,
        () => new Date(clock()),
      );
      // Owner-facing reads keep the strict contract: a hand-edited file is named
      // instead of being silently missing from the answer. Chat degrades instead.
      if (
        command === 'list' ||
        command === 'show' ||
        command === 'recall' ||
        command === 'whats-left' ||
        command === 'revisions'
      )
        store.assertReadable();
      if (command === 'setup' || command === 'settings') {
        if (command === 'settings' && args.length) refuse('usage: settings');
        const { setup } = await import('./setup.js');
        const rendered = await setup(
          { ws, store, trail, clock, json },
          args.includes('--nostr'),
          command === 'settings',
          args.includes('--telegram'),
        );
        if (firstRun && process.stdin.isTTY && storedModel(rootPath, slug))
          return await chat(ws, {});
        console.log(json ? JSON.stringify(rendered.json) : rendered.text);
        return 0;
      }
      if (command === 'gateway' && args[0] === 'start' && args.length === 1) {
        allow(ws, 'admin');
        configuredModel(ws);
        const { connectLocal, ensureGateway, gatewayState } =
          await import('./local-client.js');
        const { gatewayConfig } = await import('./channel.js');
        await ensureGateway(ws);
        (await connectLocal(ws)).close();
        const account = gatewayConfig(ws, true).nostr?.pubkey;
        console.log(
          JSON.stringify({
            ...(await gatewayState(ws)),
            ...(account ? { nostrPubkey: account } : {}),
          }),
        );
        return 0;
      }
      if (command === 'gateway' && args[0] === 'status' && args.length === 1) {
        const { gatewayState } = await import('./local-client.js');
        console.log(JSON.stringify(await gatewayState(ws)));
        return 0;
      }
      if (command === 'gateway' && args[0] === 'stop' && args.length === 1) {
        console.log(JSON.stringify(await stopGateway(ws)));
        return 0;
      }
      if ((command === 'serve' || command === 'gateway') && !args.length) {
        const { gatewayConfig, runGateway } = await import('./channel.js');
        const { nostr, nostrKey, nostrKeyPath, telegram } =
          await import('./channel-transport.js');
        const config = gatewayConfig(ws, true);
        const stop = new AbortController();
        const shutdown = () => {
          if (stop.signal.aborted) process.exit(1);
          console.error('HermitCrab gateway stopping');
          stop.abort();
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        const channels: Channel[] = [];
        try {
          if (config.nostr)
            channels.push(
              nostr(config.nostr, nostrKey(ws.root, nostrKeyPath(ws))),
            );
          if (config.telegram) {
            const saved = await new FileCredentialStore(ws).read('telegram');
            try {
              channels.push(
                await telegram(
                  config.telegram,
                  process.env.HERMITCRAB_TELEGRAM_TOKEN ||
                    (saved?.type === 'api_key' ? saved.key : undefined),
                  stop.signal,
                  undefined,
                  false,
                ),
              );
            } catch (error) {
              if (stop.signal.aborted) return 0;
              console.error(
                'Telegram disabled: check configured bot credentials, then restart the gateway.',
              );
            }
          }
          if (!stop.signal.aborted) {
            console.error('HermitCrab gateway listening');
            if (config.nostr)
              console.error(
                `Nostr assistant public key: ${config.nostr.pubkey}`,
              );
            await runGateway(
              store,
              channels,
              clock,
              () => configuredModel(ws),
              stop.signal,
            );
          }
          return 0;
        } finally {
          process.off('SIGINT', shutdown);
          process.off('SIGTERM', shutdown);
          for (const channel of channels) channel.close?.();
        }
      }
      if (
        command === 'gateway' &&
        args.length === 1 &&
        args[0] === 'receipts'
      ) {
        const { channelReceipts } = await import('./channel.js');
        console.log(JSON.stringify(channelReceipts(ws)));
        return 0;
      }
      if (command === 'channels' && args[0] === 'npub') {
        if (args.length !== 1) refuse('usage: channels npub');
        const { gatewayConfig } = await import('./channel.js');
        const account = gatewayConfig(ws, true).nostr?.pubkey;
        if (!account) refuse('Nostr is not configured; run hc setup --nostr');
        const npub = npubEncode(account);
        console.log(json ? JSON.stringify({ npub }) : npub);
        return 0;
      }
      const idle = async () => {
        if (!stat(ws.database)) return;
        const { openRuntime } = await import('./pi/runtime.js');
        const runtime = await openRuntime(store, undefined, clock);
        try {
          const view = await runtime.harness!.inspect(ctx);
          if (view.tasks.length || view.submissions.length)
            refuse('pending turn; resume before owner mutations');
        } finally {
          await runtime.close();
        }
      };
      if (command === 'chat') {
        let ref: string | undefined;
        let model: string | undefined;
        for (let index = 0; index < args.length; index += 1) {
          if (args[index] === '--model') {
            if (model !== undefined || !args[index + 1])
              refuse('usage: chat [SESSION_REF] [--model NAME]');
            model = args[(index += 1)];
          } else if (!ref && !args[index].startsWith('--')) ref = args[index];
          else refuse('usage: chat [SESSION_REF] [--model NAME]');
        }
        if (model) namedModel(ws, model);
        else if (!ref) configuredModel(ws);
        return await chat(ws, { ref, model });
      }
      const [a, b, c] = args;
      let result: unknown;
      const rendered = await operator(command, args, {
        ws,
        store,
        trail,
        clock,
        json,
      });
      if (rendered) {
        console.log(json ? JSON.stringify(rendered.json) : rendered.text);
        return command === 'doctor' &&
          object(rendered.json) &&
          rendered.json.ok === false
          ? 1
          : 0;
      }
      if (command === 'onboarding') {
        if (
          args.length !== 1 ||
          !['status', 'pause', 'resume', 'complete', 'reset'].includes(a)
        )
          refuse('usage: onboarding status|pause|resume|complete|reset');
        allow(ws, 'admin');
        const row = { identity: ws.identity, command, id: a };
        if (a !== 'status') {
          await idle();
          trail.record('owner.attempt', row);
        }
        const state = new Onboarding(ws, clock).control(a);
        if (a !== 'status')
          trail.record('owner.result', { ...row, status: state.status });
        result = state;
      } else if (
        command === 'turn' ||
        command === 'resume' ||
        (command === 'session' && (a === 'turn' || a === 'resume'))
      ) {
        const explicit = command === 'session';
        const operation = explicit ? a : command;
        const ref = explicit ? b : undefined;
        const parameters = explicit ? args.slice(2) : args;
        const [provider, modelId, request, prompt] = parameters;
        if (
          (explicit && !ref) ||
          parameters.length !== (operation === 'turn' ? 4 : 3) ||
          !provider ||
          !modelId ||
          !request ||
          (operation === 'turn' && !prompt)
        ) {
          refuse(
            'usage: turn PROVIDER MODEL REQUEST_ID PROMPT | resume PROVIDER MODEL SUBMISSION_ID | session turn REF PROVIDER MODEL REQUEST_ID PROMPT | session resume REF PROVIDER MODEL SUBMISSION_ID',
          );
        }
        const { liveRef } = await import('./pi/sessions.js');
        const { openRuntime } = await import('./pi/runtime.js');
        const id = ref ? liveRef(ws, ref) : ROOT_CONVERSATION_ID;
        turnRuntime = await openRuntime(store, { provider, modelId }, clock);
        const turnResult = await turnRuntime.turn(
          operation === 'turn' ? { request, prompt } : { resume: request },
          (token) => console.error(`submission ${token}`),
          id,
          explicit,
        );
        result = { ...turnResult, usage: await turnRuntime.usage() };
      } else if (command === 'session') {
        if (!(
          (a === 'list' && args.length === 1) ||
          (['show', 'search', 'export', 'reset', 'failure'].includes(a) &&
            args.length === 2 &&
            b) ||
          (a === 'new' &&
            (args.length === 1 ||
              (args.length === 2 && b) ||
              (args.length === 3 && b && c)))
        )) {
          refuse(
            'usage: session list|show REF|search TEXT|export REF|reset REF|new [MODEL | PROVIDER MODEL]|failure SUBMISSION_REF',
          );
        }
        let selected: ReturnType<typeof configuredModel> | undefined;
        if (a === 'new') {
          if (!b) selected = configuredModel(ws);
          else selected = c ? { provider: b, modelId: c } : namedModel(ws, b);
        }
        const { liveRef, sessionView } = await import('./pi/sessions.js');
        const { openRuntime } = await import('./pi/runtime.js');
        const runtime = await openRuntime(store, selected, clock);
        try {
          if (a === 'reset') result = await runtime.reset(liveRef(ws, b));
          else if (a === 'new') result = await runtime.newSession();
          else if (
            a === 'list' ||
            a === 'show' ||
            a === 'search' ||
            a === 'export' ||
            a === 'failure'
          )
            result = await sessionView(ws, runtime.harness, a, b);
        } finally {
          await runtime.close();
        }
      } else if (
        command === 'archive' &&
        (a === 'export' || a === 'import') &&
        (args.length === 2 || (a === 'import' && args.length === 3)) &&
        b
      ) {
        const { archive } = await import('./archive.js');
        const { openRuntime } = await import('./pi/runtime.js');
        const runtime = await openRuntime(store, undefined, clock);
        try {
          result = await archive(store, runtime.harness, a, b, boundary, c);
        } finally {
          await runtime.close();
        }
      } else if (command === 'history' && args.length === 0) {
        if (!stat(ws.database)) result = [];
        else {
          const { openRuntime } = await import('./pi/runtime.js');
          const runtime = await openRuntime(store, undefined, clock);
          try {
            const conv = await runtime.harness!.conversation(
              ROOT_CONVERSATION_ID,
              ctx,
            );
            result = conv
              ? (
                  await conv.entries(
                    { order: 'ascending' },
                    200,
                    undefined,
                    ctx,
                  )
                ).items
              : [];
          } finally {
            await runtime.close();
          }
        }
      } else if (command === 'index' && a === 'rebuild' && args.length === 1) {
        await idle();
        result = store.rebuildIndex();
      } else if (command === 'save') {
        let due: string | undefined;
        let priority: string | undefined;
        let relatedGoal: string | undefined;
        const related: string[] = [];
        const values: string[] = [];
        const syntax =
          'usage: save CATEGORY TITLE BODY [--due VALUE] [--priority p1|p2|p3] [--related ID]... [--related-goal ID]';
        for (let index = 0; index < args.length; index += 1) {
          const key = args[index];
          if (
            !['--due', '--priority', '--related', '--related-goal'].includes(
              key,
            )
          ) {
            values.push(key);
            continue;
          }
          const value = args[++index];
          if (!value) refuse(syntax);
          if (key === '--due') due = value;
          else if (key === '--priority') priority = value;
          else if (key === '--related-goal') relatedGoal = value;
          else related.push(value);
        }
        if (values.length !== 3) refuse(syntax);
        await idle();
        result = await store.create({
          category: memoryCategory(values[0]),
          title: values[1],
          body: values[2],
          due,
          priority,
          related,
          relatedGoal,
          source: 'owner:cli',
        });
      } else if (command === 'ingest' && args.length === 1) {
        await idle();
        const { ingestPage } = await import('./web.js');
        const row = { identity: ws.identity, command: 'ingest' };
        trail.record('owner.attempt', row);
        result = await ingestPage(ws, args[0]);
        trail.record('owner.result', {
          ...row,
          status: (result as { status: string }).status,
          id: (result as { id: string }).id,
        });
      } else if (
        (command === 'recall' &&
          (args.length === 1 || (args.length === 2 && b))) ||
        (command === 'whats-left' && args.length === 0)
      ) {
        if (command === 'whats-left') {
          result = overview(store, clock);
        } else result = store.recall(a, b ? memoryCategory(b) : undefined);
      } else if (command === 'approve' && args.length >= 2) {
        const { approve, approvalAction } = await import('./approvals.js');
        result = approve(ws, trail, approvalAction(a), args.slice(1));
      } else if (command === 'purge' && args.length === 3) {
        await idle();
        const { consume } = await import('./approvals.js');
        consume(ws, trail, 'purge', [a, b], c);
        result = (categories as readonly string[]).includes(a)
          ? store.purge(b, memoryCategory(a))
          : new RecordStore(ws, storeName(a)).purge(b);
      } else if (command === 'memory' && a === 'review' && args.length === 1) {
        const { memoryReviews } = await import('./background.js');
        result = memoryReviews(store);
      } else if (command === 'memory' && a === 'archive' && args.length === 1) {
        await idle();
        const row = { identity: ws.identity, command: 'memory.archive' };
        trail.record('owner.attempt', row);
        result = store.archiveStale();
        trail.record('owner.result', {
          ...row,
          status: (result as { status: string }).status,
          archived: (result as { archived: number }).archived,
        });
      } else if (command === 'memory' && a === 'recover' && args.length === 1) {
        await idle();
        const row = { identity: ws.identity, command: 'memory.recover' };
        trail.record('owner.attempt', row);
        const recovered = await store.recoverMerges();
        const value = {
          status: recovered ? 'recovered' : 'unchanged',
          recovered,
        };
        result = value;
        trail.record('owner.result', { ...row, status: value.status });
      } else if (command === 'tick' && !args.length) {
        const { tickBackground } = await import('./background.js');
        const reminders = await tickReminders(
          new Reminders(ws, clock),
          tickBoundary,
        );
        const background = await tickBackground(store, clock, () =>
          configuredModel(ws),
        );
        result = { ...reminders, background };
      } else if (command === 'reminder') {
        const reminders = new Reminders(ws, clock);
        if (a === 'list' && args.length === 1)
          result = reminders.list(undefined, { delivery: true });
        else if (a === 'show' && args.length === 2)
          result = reminders.list(b, { delivery: true });
        else if (a === 'receipts' && args.length === 1)
          result = reminderReceipts(ws);
        else if (
          a === 'add' &&
          (((b === 'at' || b === 'every') && args.length === 5) ||
            ((b === 'calendar' || b === 'before') && args.length === 6))
        ) {
          await idle();
          trail.record('owner.attempt', {
            identity: ws.identity,
            command: 'reminder.add',
          });
          const selection = args[3];
          const value = reminders.create({
            kind: b === 'before' ? 'at' : b,
            at: b === 'at' ? c : undefined,
            seconds: b === 'every' && /^\d+$/.test(c) ? Number(c) : undefined,
            ...(b === 'before'
              ? {
                  event_at: c,
                  remind_before: /^\d+$/.test(selection)
                    ? Number(selection)
                    : undefined,
                }
              : {}),
            ...(b === 'calendar'
              ? {
                  local_time: c,
                  days:
                    selection === 'daily'
                      ? undefined
                      : selection === 'weekdays'
                        ? calendarWeekdays.slice(1, 6)
                        : selection.split(','),
                }
              : {}),
            title: args.at(-2)!,
            body: args.at(-1)!,
            source: `owner:${randomUUID()}`,
          });
          trail.record('owner.result', {
            identity: ws.identity,
            command: 'reminder.add',
            id: value.id,
            status: value.status,
          });
          result = value;
        } else if (
          (a === 'pause' || a === 'resume' || a === 'cancel') &&
          args.length === 2
        ) {
          await idle();
          const row = {
            identity: ws.identity,
            command: `reminder.${a}`,
            id: b,
          };
          trail.record('owner.attempt', row);
          const value = await reminders.change(b, a);
          trail.record('owner.result', { ...row, status: value.status });
          result = value;
        } else refuse(`usage: ${reminderUsage}`);
      } else if (command === 'store' && args.length >= 2) {
        const records = new RecordStore(ws, storeName(a));
        if (
          (b === 'list' && args.length === 2) ||
          (b === 'show' && args.length === 3)
        )
          records.assertReadable();
        if (b === 'list' && args.length === 2) result = records.list();
        else if (b === 'show' && args.length === 3) result = records.show(c);
        else if (b === 'save' && args.length >= 4) {
          const rest = args.slice(3);
          const at = rest.indexOf('--collection');
          const collection = at === -1 ? undefined : rest[at + 1];
          const body = (at === -1 ? rest : rest.slice(0, at)).join(' ');
          if (
            !body.trim() ||
            (at !== -1 && (!collection || rest.length !== at + 2))
          )
            refuse('usage: store STORE save TITLE BODY [--collection NAME]');
          await idle();
          result = records.create({
            title: c,
            body,
            source: 'owner:cli',
            ...(collection ? { collection } : {}),
          });
        } else if (b === 'remove' && args.length === 3) {
          await idle();
          result = records.remove(c);
        } else
          refuse(
            'usage: store STORE list|show ID|save TITLE BODY [--collection NAME]|remove ID',
          );
      } else if (command === 'journal' && args.length >= 1) {
        const journal = new Journal(ws);
        if (a === 'list' && args.length === 1) result = journal.dates();
        else if (a === 'show' && args.length <= 2) result = journal.show(b);
        else if (a === 'append' && args.length === 2) {
          await idle();
          result = journal.append(b);
        } else refuse('usage: journal list|show [YYYY-MM-DD]|append TEXT');
      } else if (
        command === 'list' &&
        (args.length === 0 ||
          (args.length === 1 &&
            a &&
            !['add', 'show', 'check', 'uncheck', 'remove', 'undo'].includes(a)))
      ) {
        result = a ? store.memoryList(memoryCategory(a)) : store.list();
      } else if (
        command === 'list' &&
        ['add', 'show', 'check', 'uncheck', 'remove', 'undo'].includes(
          a ?? '',
        ) &&
        args.length >= 1
      ) {
        // A checklist is addressed by a title, which may contain spaces.
        const operation = a!;
        const rest = args.slice(1);
        let version: string | undefined;
        if (operation === 'undo' && rest.length > 1) {
          // An exact ID leaves one optional version; a title may end in a number.
          if (!rest.at(-1)?.trim()) refuse('invalid snapshot order');
          const fullRef = rest.join(' ').trim();
          const existing = new RecordStore(ws, 'lists').checklistRecord(
            fullRef,
          );
          if (!existing && /^[1-9][0-9]{0,11}$/u.test(rest.at(-1)!))
            version = rest.pop();
          else if (!existing && uuid.test(rest[0] ?? ''))
            refuse('invalid snapshot order');
        }
        const item =
          operation === 'show' || operation === 'undo' ? undefined : rest.pop();
        const ref = rest.join(' ').trim();
        if (!ref || (!item && operation !== 'show' && operation !== 'undo'))
          refuse(
            'usage: list add REF ITEM|show REF|check REF ITEM|uncheck REF ITEM|remove REF ITEM|undo REF [VERSION]',
          );
        const lists = new RecordStore(ws, 'lists');
        const found = lists.checklistRecord(ref);
        if (!found) refuse('checklist not found');
        const row = {
          identity: ws.identity,
          command: `list.${operation}`,
          id: found.id,
        };
        if (operation === 'show') {
          result = {
            id: found.id,
            title: found.title,
            revision: found.revision,
            ...checklistView(found.body),
          };
        } else if (operation === 'undo') {
          await idle();
          trail.record('owner.attempt', row);
          result = {
            ...(await lists.undo(
              found.id,
              version ? Number(version) : undefined,
            )),
            title: found.title,
          };
          trail.record('owner.result', { ...row, status: 'restored' });
        } else {
          await idle();
          trail.record('owner.attempt', row);
          result = {
            ...(await lists.update(
              found.id,
              found.revision,
              operation === 'add'
                ? addItems(found.body, [item!])
                : editItem(
                    found.body,
                    operation as 'check' | 'uncheck' | 'remove',
                    item!,
                  ),
            )),
            title: found.title,
          };
          trail.record('owner.result', { ...row, status: 'changed' });
        }
      } else if (command === 'status' && args.length === 2) {
        await idle();
        const row = { identity: ws.identity, command: 'status', id: a };
        trail.record('owner.attempt', row);
        result = await store.setStatus(a, b);
        trail.record('owner.result', { ...row, status: 'changed', value: b });
      } else if (command === 'show' && args.length === 1)
        result = store.show(a);
      else if (command === 'revisions' && args.length === 1) {
        try {
          result = store.revisions(a);
        } catch (error) {
          if (!(error instanceof Refusal) || error.code !== 'fact_not_found')
            throw error;
        }
        if (result === undefined) {
          for (const name of stores) {
            const records = new RecordStore(ws, storeName(name));
            records.assertReadable();
            if (!records.find(a)) continue;
            result = records.revisions(a);
            break;
          }
        }
        if (result === undefined) refuse('fact not found', 'fact_not_found');
      } else if (
        (command === 'forget' || command === 'restore') &&
        args.length === 1
      ) {
        await idle();
        result = await changeSuppression(store, trail, command, a);
      } else if (
        (command === 'correct' && args.length >= 3) ||
        (command === 'undo' &&
          (args.length === 1 || (args.length === 2 && /^[1-9][0-9]*$/.test(b))))
      ) {
        await idle();
        let id = a;
        let revision = b;
        let body = c;
        let metadata:
          { due?: string | null; priority?: string | null } | undefined;
        if (command === 'correct') {
          const values: string[] = [];
          let due: string | null | undefined;
          let priority: string | null | undefined;
          const syntax =
            'usage: correct ID REVISION BODY [--due VALUE] [--priority p1|p2|p3]';
          for (let index = 0; index < args.length; index += 1) {
            const key = args[index];
            if (key === '--due' || key === '--priority') {
              const value = args[++index];
              if (value === undefined) refuse(syntax);
              if (key === '--due') due = value;
              else priority = value;
            } else if (key.startsWith('--')) refuse(syntax);
            else values.push(key);
          }
          if (values.length < 2 || values.length > 3) refuse(syntax);
          id = values[0];
          revision = values[1];
          body = values[2];
          metadata =
            due !== undefined || priority !== undefined
              ? { due, priority }
              : undefined;
          if (body === undefined) {
            if (!metadata) refuse(syntax);
            body = store.show(id).body;
          }
        }
        const owner = { identity: ws.identity, command, id };
        trail.record('owner.attempt', owner);
        if (command === 'correct') {
          result = await store.correct(
            id,
            revision,
            body!,
            undefined,
            'owner:cli',
            undefined,
            metadata,
          );
        } else {
          const version = b ? Number(b) : undefined;
          let memoryError: unknown;
          try {
            result = await store.undo(a, version);
          } catch (error) {
            if (!(error instanceof Refusal) || error.code !== 'fact_not_found')
              throw error;
            memoryError = error;
          }
          if (result === undefined) {
            for (const name of stores) {
              const records = new RecordStore(ws, storeName(name));
              if (!records.find(a)) continue;
              const undone = records.undo(a, version);
              result = { ...undone, title: records.show(a).title };
              break;
            }
          }
          if (result === undefined) throw memoryError;
        }
        trail.record('owner.result', {
          ...owner,
          status:
            object(result) && typeof result.status === 'string'
              ? result.status
              : undefined,
          revision:
            object(result) && typeof result.revision === 'string'
              ? result.revision
              : undefined,
        });
      } else refuse('invalid command or arguments');
      console.log(json ? JSON.stringify(result) : human(command, args, result));
      await turnRuntime?.afterReply();
      return typeof result === 'object' &&
        result !== null &&
        'status' in result &&
        (result.status === 'unanswered' || result.status === 'unresolved')
        ? 1
        : 0;
    } finally {
      try {
        await turnRuntime?.close();
      } finally {
        lock?.close();
      }
    }
  } catch (error) {
    const message =
      error instanceof Refusal ? error.message : 'workspace operation failed';
    try {
      audit?.record('owner.refused', { identity, command, reason: message });
    } catch {
      // The trail is unavailable; report the original failure instead.
    }
    console.error(message);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
)
  process.exitCode = await main();
