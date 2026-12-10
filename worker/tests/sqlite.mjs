// Real in-memory SQLite (node:sqlite) behind the same exec() surface as
// ctx.storage.sql. Unit tests therefore exercise the exact SQL used in
// production; the integration suite repeats it in real workerd SQLite.
import { DatabaseSync } from "node:sqlite";

export class NodeSql {
  constructor() {
    this.db = new DatabaseSync(":memory:");
  }

  exec(sql, ...params) {
    const trimmed = sql.trim();
    // store.ensureSchema sends the whole DDL script in one exec().
    if (/;[\s\S]*\S/.test(trimmed)) {
      this.db.exec(sql);
      return { toArray: () => [] };
    }
    const statement = this.db.prepare(sql);
    if (/^(SELECT|WITH)\b/i.test(trimmed)) {
      const result = statement.all(...params);
      return { toArray: () => result };
    }
    statement.run(...params);
    return { toArray: () => [] };
  }
}

/** Fake DurableObjectState: { storage: { sql, setAlarm } }. */
export function fakeCtx() {
  const sql = new NodeSql();
  const alarms = [];
  return {
    sql,
    alarms,
    ctx: {
      storage: {
        sql,
        setAlarm: (ms) => {
          alarms.push(ms);
        },
      },
    },
  };
}
