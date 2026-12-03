// Шифрует src/** в enc/ паролем из .password: PBKDF2-SHA256 -> AES-256-GCM.
// Имя файла в enc = хеш пути, чтобы по репозиторию не читались названия проектов.
// Запуск: node tools/encrypt.mjs
import { createHash, pbkdf2Sync, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, rmSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ITER = 250000;
const pass = readFileSync(join(root, ".password"), "utf8").trim();
// соль постоянная: иначе после каждой выкладки сохранённый в браузере ключ перестаёт подходить и пароль спрашивают заново
let salt;
try { salt = Buffer.from(JSON.parse(readFileSync(join(root, "enc", "meta.json"), "utf8")).salt, "base64"); }
catch { salt = randomBytes(16); }
const key = pbkdf2Sync(pass, salt, ITER, 32, "sha256");

function seal(buf) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
}
const nameOf = p => createHash("sha256").update(salt).update(p).digest("hex").slice(0, 24);
const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);

// Рефы Диана правит прямо на странице (кнопки в блоке «Рефы»), страница сама коммитит enc-файл проекта.
// Поэтому перед шифрованием подтягиваем репозиторий и берём рефы из выложенной версии: на сайте они главнее, чем в src.
try { execSync("git pull --ff-only -q", { cwd: root, stdio: "inherit" }); }
catch { console.error("git pull не прошёл: сначала разберись с репозиторием, иначе можно стереть рефы с сайта"); process.exit(1); }
function unseal(buf) {
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
}
// REFS_LOCAL=1 — свои правки рефов в src главнее: рефы с сайта не забирать (сначала обычный запуск, потом правка src, потом этот)
if (!process.env.REFS_LOCAL) for (const f of walk(join(root, "src", "data")).filter(f => /\.json$/.test(f) && !/pay\.json$/.test(f))) {
  const p = relative(join(root, "src"), f).split("\\").join("/"), ef = join(root, "enc", nameOf(p));
  if (!existsSync(ef)) continue;
  let site; try { site = JSON.parse(unseal(readFileSync(ef))); } catch { continue; }
  const raw = readFileSync(f, "utf8"), local = JSON.parse(raw);
  let changed = false;
  for (const [k, b] of Object.entries(site.briefs || {})) {
    if (!b.refs || !local.briefs?.[k]) continue;
    if (JSON.stringify(local.briefs[k].refs || []) !== JSON.stringify(b.refs)) { local.briefs[k].refs = b.refs; changed = true; }
  }
  if (changed) {
    const ind = /\n {2}"/.test(raw) ? 2 : 1;
    writeFileSync(f, JSON.stringify(local, null, ind) + (raw.endsWith("\n") ? "\n" : ""));
    console.log("рефы взяты с сайта:", p);
  }
}

const out = join(root, "enc");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
// pay.json шифруется отдельно своим паролем (tools/pay_build.mjs), в общий enc его класть нельзя
const files = walk(join(root, "src")).filter(f => !/[\\/]data[\\/]pay\.json$/.test(f));
for (const f of files) {
  const p = relative(join(root, "src"), f).split("\\").join("/");
  writeFileSync(join(out, nameOf(p)), seal(readFileSync(f)));
}
writeFileSync(join(out, "meta.json"), JSON.stringify({
  salt: salt.toString("base64"), iter: ITER, check: seal(Buffer.from("ok")).toString("base64"),
}));
console.log("encrypted:", files.length);
