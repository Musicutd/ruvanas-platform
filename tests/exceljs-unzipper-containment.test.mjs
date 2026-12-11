import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import JSZip from "jszip";

// Resolve the dependency ExcelJS actually loads, even if npm nests it.
const require = createRequire(import.meta.url);
const excelRequire = createRequire(require.resolve("exceljs"));
const unzipper = excelRequire("unzipper");

for (const mode of ["Extract", "Open.buffer"]) {
  test(`ExcelJS unzipper ${mode} blocks sibling-prefix traversal and retains nested files`, { timeout: 5000 }, async (t) => {
    const zip = new JSZip();
    zip.file("nested/valid.txt", "allowed content", { createFolders: false });
    zip.file("../dest-evil/escaped.txt", "must not be written", { createFolders: false });
    const archive = await zip.generateAsync({ type: "nodebuffer" });
    const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ruvanas-unzipper-test-"));
    t.after(async () => {
      assert.equal(path.dirname(temporaryRoot), path.resolve(os.tmpdir()));
      assert.ok(path.basename(temporaryRoot).startsWith("ruvanas-unzipper-test-"));
      await rm(temporaryRoot, { recursive: true, force: true });
    });
    const destination = path.join(temporaryRoot, "dest");
    const writes = [];
    const options = {
      path: destination,
      // Capture file contents in memory; extraction-created directories stay in our temporary root.
      getWriter({ path: filePath }) {
        const write = { path: filePath, chunks: [] };
        writes.push(write);
        return new Writable({
          write(chunk, _encoding, callback) {
            write.chunks.push(Buffer.from(chunk));
            callback();
          }
        });
      }
    };
    if (mode === "Extract") {
      const extractor = unzipper.Extract(options);
      const complete = extractor.promise();
      Readable.from([archive]).pipe(extractor);
      await complete;
    } else {
      const directory = await unzipper.Open.buffer(archive);
      await directory.extract(options);
    }
    assert.deepEqual(writes.map(write => write.path), [path.join(destination, "nested", "valid.txt")],
      "only files contained within the extraction destination may reach the writer");
    assert.equal(Buffer.concat(writes[0].chunks).toString("utf8"), "allowed content");
  });
}
