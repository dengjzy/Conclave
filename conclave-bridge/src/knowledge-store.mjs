import { defaultFreshSettings, freshSettings, savedContext } from './fresh-resume.mjs'
import { validateRating } from './ratings.mjs'

export function migrateKnowledge(db) {
  db.exec(`
    ALTER TABLE projects ADD COLUMN vault_dir TEXT;
    ALTER TABLE projects ADD COLUMN vault_slug TEXT;
    ALTER TABLE projects ADD COLUMN auto_distill INTEGER NOT NULL DEFAULT 0 CHECK(auto_distill IN (0,1));
    ALTER TABLE tasks ADD COLUMN rework_line_id TEXT;
    ALTER TABLE task_runs ADD COLUMN usage_reported INTEGER;
    ALTER TABLE task_runs ADD COLUMN rating INTEGER CHECK(rating BETWEEN 1 AND 5);
    ALTER TABLE task_runs ADD COLUMN first_judgment TEXT CHECK(first_judgment IN ('accepted','changes'));
    ALTER TABLE task_runs ADD COLUMN provider_session_id TEXT;
    ALTER TABLE task_runs ADD COLUMN cost_usd REAL;
    ALTER TABLE task_runs ADD COLUMN saved_tokens_est INTEGER;
    CREATE TABLE fresh_settings (id INTEGER PRIMARY KEY CHECK(id=1), settings_json TEXT NOT NULL) STRICT;
    CREATE TABLE fresh_transitions (
      from_run TEXT PRIMARY KEY REFERENCES task_runs(id), to_run TEXT UNIQUE REFERENCES task_runs(id),
      before_tokens INTEGER, prompt TEXT NOT NULL, upstream_json TEXT NOT NULL DEFAULT '[]', measured INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE vault_distillations (
      source_run TEXT PRIMARY KEY REFERENCES task_runs(id), topic TEXT NOT NULL, run_id TEXT UNIQUE REFERENCES task_runs(id),
      applied INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE vault_archives (task_id TEXT PRIMARY KEY REFERENCES tasks(id)) STRICT;
    CREATE TABLE vault_acceptances (source_run TEXT PRIMARY KEY REFERENCES task_runs(id), applied INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE vault_decisions (event_id TEXT PRIMARY KEY REFERENCES inbox_events(id), task_id TEXT NOT NULL REFERENCES tasks(id),
      content TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0) STRICT;
  `)
}

export function knowledgeRecords(db) {
  const getFreshSettings = () => freshSettings(JSON.parse(db.prepare('SELECT settings_json FROM fresh_settings WHERE id=1').get()?.settings_json || '{}'))
  return {
    getFreshSettings,
    vaultProject(id) {
      const project = db.prepare('SELECT * FROM projects WHERE id=?').get(id)
      if (project && !project.vault_slug) {
        const slug = project.name.normalize('NFC').replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 56) || 'project'
        project.vault_slug = slug + '-' + project.id
        db.prepare('UPDATE projects SET vault_slug=? WHERE id=? AND vault_slug IS NULL').run(project.vault_slug, id)
      }
      return project
    },
    saveFreshSettings(patch) {
      const settings = freshSettings(patch, getFreshSettings())
      db.prepare('INSERT OR REPLACE INTO fresh_settings VALUES (1,?)').run(JSON.stringify(settings))
      return settings
    },
    setVaultProject(id, location, auto) {
      db.prepare('UPDATE projects SET vault_dir=?, auto_distill=? WHERE id=?').run(location, Number(auto), id)
    },
    reserveFresh(source, before, prompt, references = []) {
      db.prepare('INSERT OR IGNORE INTO fresh_transitions(from_run,before_tokens,prompt,upstream_json) VALUES (?,?,?,?)')
        .run(source.id, before, prompt, JSON.stringify(references))
      return db.prepare('SELECT * FROM fresh_transitions WHERE from_run=?').get(source.id)
    },
    linkFresh(from, to) { db.prepare('UPDATE fresh_transitions SET to_run=? WHERE from_run=?').run(to, from) },
    pendingFresh() { return db.prepare('SELECT * FROM fresh_transitions WHERE measured=0').all() },
    measureFresh(transition, after) {
      const saved = savedContext(transition.before_tokens, after)
      if (saved !== null) db.prepare('UPDATE task_runs SET saved_tokens_est=coalesce(saved_tokens_est,?) WHERE id=?').run(saved, transition.to_run)
      db.prepare('UPDATE fresh_transitions SET measured=1 WHERE from_run=?').run(transition.from_run)
    },
    judgeRun(id, judgment) {
      db.prepare('UPDATE task_runs SET first_judgment=coalesce(first_judgment,?) WHERE id=?').run(judgment, id)
    },
    noteRework(task) {
      if (task.line_id) db.prepare('UPDATE tasks SET rework_line_id=? WHERE id=?').run(task.line_id, task.id)
    },
    clearRework(id) { db.prepare('UPDATE tasks SET rework_line_id=NULL WHERE id=?').run(id) },
    reportUsage(id, present) {
      db.prepare('UPDATE task_runs SET usage_reported=min(coalesce(usage_reported,1),?) WHERE id=?').run(Number(present), id)
    },
    rateRun(id, rating) { db.prepare('UPDATE task_runs SET rating=? WHERE id=?').run(validateRating(rating), id) },
    setSession(id, session) { db.prepare('UPDATE task_runs SET provider_session_id=? WHERE id=? AND provider_session_id IS NOT ?').run(session, id, session) },
    setRunCost(id, cost) { db.prepare('UPDATE task_runs SET cost_usd=? WHERE id=? AND cost_usd IS NOT ?').run(cost, id, cost) },
    statsRuns: () => db.prepare('SELECT * FROM task_runs ORDER BY node_id,agent,model,role').all(),
    pendingArchives() {
      return db.prepare(`SELECT t.* FROM tasks t WHERE t.status='archived' AND t.project_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM vault_archives a WHERE a.task_id=t.id)`).all()
    },
    finishArchive(id) { db.prepare('INSERT OR IGNORE INTO vault_archives VALUES (?)').run(id) },
    reserveAcceptance(source) { db.prepare('INSERT OR IGNORE INTO vault_acceptances(source_run) VALUES (?)').run(source) },
    pendingAcceptances: () => db.prepare('SELECT source_run FROM vault_acceptances WHERE applied=0').all(),
    finishAcceptance(id) { db.prepare('UPDATE vault_acceptances SET applied=1 WHERE source_run=?').run(id) },
    reserveDistill(source, topic) { db.prepare('INSERT OR IGNORE INTO vault_distillations(source_run,topic) VALUES (?,?)').run(source, topic) },
    getDistill: source => db.prepare('SELECT * FROM vault_distillations WHERE source_run=?').get(source),
    distillForRun(run) { return db.prepare('SELECT * FROM vault_distillations WHERE run_id=?').get(run) },
    linkDistill(source, run) { db.prepare('UPDATE vault_distillations SET run_id=? WHERE source_run=?').run(run, source) },
    finishDistill(source) { db.prepare('UPDATE vault_distillations SET applied=1 WHERE source_run=?').run(source) },
    pendingDistill: () => db.prepare('SELECT * FROM vault_distillations WHERE applied=0').all(),
    recordDecision(event, task, content) {
      db.prepare('INSERT OR IGNORE INTO vault_decisions(event_id,task_id,content) VALUES (?,?,?)').run(event, task, content)
    },
    pendingDecisions: () => db.prepare('SELECT * FROM vault_decisions WHERE applied=0').all(),
    finishDecision: id => db.prepare('UPDATE vault_decisions SET applied=1 WHERE event_id=?').run(id),
  }
}
