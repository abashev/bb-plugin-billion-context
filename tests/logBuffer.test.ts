import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOG_LINE_LIMIT,
  LineSplitter,
  LogBuffer,
  MAX_LINE_LENGTH,
  isDebugLine,
  toPlainText,
} from "../bili/logBuffer.ts";

test("keeps the newest 500 lines", () => {
  const buffer = new LogBuffer();
  for (let index = 1; index <= LOG_LINE_LIMIT + 1; index++) {
    buffer.append(`line ${index}`);
  }
  const entries = buffer.entries();
  assert.equal(entries.length, 500);
  assert.equal(entries[0]?.text, "line 2");
  assert.equal(entries.at(-1)?.text, "line 501");
});

test("ids keep increasing across clears", () => {
  const buffer = new LogBuffer();
  buffer.append("a");
  const [first] = buffer.entries();
  buffer.clear();
  assert.deepEqual(buffer.entries(), []);
  buffer.append("b");
  const [second] = buffer.entries();
  assert.ok(first && second && second.id > first.id);
});

test("strips terminal escapes and truncates very long lines", () => {
  assert.equal(toPlainText("\u001b[31mred\u001b[0m text"), "red text");
  const long = toPlainText("x".repeat(MAX_LINE_LENGTH + 10));
  assert.equal(long.length, MAX_LINE_LENGTH + 1);
  assert.ok(long.endsWith("…"));
});

test("splits chunks into lines and keeps partial lines for later", () => {
  const splitter = new LineSplitter();
  assert.deepEqual(splitter.push("one\r\ntw"), ["one"]);
  assert.deepEqual(splitter.push("o\nthree"), ["two"]);
  assert.deepEqual(splitter.flush(), ["three"]);
  assert.deepEqual(splitter.flush(), []);
});

test("recognises bili debug lines only by their level tag", () => {
  assert.equal(
    isDebugLine("2026-12-19T09:53:23.845 [debug] [v=0.1.219] x"),
    true,
  );
  assert.equal(
    isDebugLine("2026-12-19T09:53:23.845 [info] [v=0.1.219] [debug] x"),
    false,
  );
  assert.equal(
    isDebugLine("2026-12-19T09:53:23.845 [warn] [v=0.1.219] x"),
    false,
  );
});
