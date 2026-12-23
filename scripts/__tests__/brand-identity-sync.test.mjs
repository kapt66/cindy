import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function extractLiteral(source, regex, label) {
  const match = regex.exec(source);
  assert.ok(match, `pattern not found: ${label} (${regex})`);
  return match[1];
}

const brandIdentitySource = readSource(
  "packages/maker-shared/src/brandIdentity.ts",
);
const EXECUTABLE_NAME = extractLiteral(
  brandIdentitySource,
  /executableName:\s*'([^']+)'/,
  "brandIdentity.ts executableName",
);
const USER_DATA_DIR_NAME = extractLiteral(
  brandIdentitySource,
  /userDataDirName:\s*'([^']+)'/,
  "brandIdentity.ts userDataDirName",
);
const DB_FILE_PREFIX = extractLiteral(
  brandIdentitySource,
  /^\s*dbFilePrefix:\s*'([^']+)'/m,
  "brandIdentity.ts dbFilePrefix",
);
function extractRegionMap(source, mapName, label) {
  const blockRe = new RegExp(
    `${mapName}\\s*[:=]\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\)`,
  );
  const block = blockRe.exec(source);
  assert.ok(block, `pattern not found: ${label} (${blockRe})`);
  const map = {};
  for (const [, key, , value] of block[1].matchAll(
    /(cn|global|dev):\s*(['"])([^'"]+)\2/g,
  )) {
    map[key] = value;
  }
  assert.deepEqual(
    Object.keys(map).sort(),
    ["cn", "dev", "global"],
    `${label} 缺区域键`,
  );
  return map;
}

const EXECUTABLE_NAME_BY_REGION = extractRegionMap(
  brandIdentitySource,
  "executableNameByRegion",
  "brandIdentity.ts executableNameByRegion",
);
const FILE_ASSOCIATION_PROG_ID_BY_REGION = extractRegionMap(
  brandIdentitySource,
  "fileAssociationProgIdByRegion",
  "brandIdentity.ts fileAssociationProgIdByRegion",
);

test("ci/lib.mjs PACKAGED_APP_NAME_BY_REGION mirrors brandIdentity.executableNameByRegion", () => {
  const expected = extractRegionMap(
    brandIdentitySource,
    "executableNameByRegion",
    "brandIdentity.ts executableNameByRegion",
  );
  const libSource = readSource("apps/desktop/scripts/ci/lib.mjs");
  const actual = extractRegionMap(
    libSource,
    "PACKAGED_APP_NAME_BY_REGION",
    "ci/lib.mjs PACKAGED_APP_NAME_BY_REGION",
  );
  assert.deepEqual(actual, expected);
});

test("ci/lib.mjs PACKAGED_APP_ID_BY_REGION mirrors brandIdentity.appIdByRegion", () => {
  const expected = extractRegionMap(
    brandIdentitySource,
    "appIdByRegion",
    "brandIdentity.ts appIdByRegion",
  );
  const libSource = readSource("apps/desktop/scripts/ci/lib.mjs");
  const actual = extractRegionMap(
    libSource,
    "PACKAGED_APP_ID_BY_REGION",
    "ci/lib.mjs PACKAGED_APP_ID_BY_REGION",
  );
  assert.deepEqual(actual, expected);
});

test("smoke-packaged.mjs PACKAGED_APP_NAME mirrors brandIdentity.executableName", () => {
  const smokeSource = readSource("apps/desktop/scripts/smoke-packaged.mjs");
  const value = extractLiteral(
    smokeSource,
    /const PACKAGED_APP_NAME = '([^']+)';/,
    "smoke-packaged.mjs PACKAGED_APP_NAME",
  );
  assert.equal(value, EXECUTABLE_NAME);
});

test("restart-desktop-remote.mjs BRAND_USER_DATA_DIR_NAME mirrors brandIdentity.userDataDirName", () => {
  const restartSource = readSource("scripts/restart-desktop-remote.mjs");
  const value = extractLiteral(
    restartSource,
    /export const BRAND_USER_DATA_DIR_NAME = ['"]([^'"]+)['"];/,
    "restart-desktop-remote.mjs BRAND_USER_DATA_DIR_NAME",
  );
  assert.equal(value, USER_DATA_DIR_NAME);
});

test("desktop dev userData region map mirrors brandIdentity.userDataDirNameByRegion", () => {
  const expected = extractRegionMap(
    brandIdentitySource,
    "userDataDirNameByRegion",
    "brandIdentity.ts userDataDirNameByRegion",
  );
  const regionSource = readSource("scripts/shared/desktop-dev-region.mjs");
  const actual = extractRegionMap(
    regionSource,
    "DESKTOP_USER_DATA_DIR_NAME_BY_REGION",
    "desktop-dev-region.mjs DESKTOP_USER_DATA_DIR_NAME_BY_REGION",
  );
  assert.deepEqual(actual, expected);
});

test("desktop package.json productName mirrors brandIdentity.userDataDirName", () => {
  const pkg = JSON.parse(readSource("apps/desktop/package.json"));
  assert.equal(pkg.productName, USER_DATA_DIR_NAME);
});

test("installer.nsh Windows 安装身份字面量镜像 brandIdentity.executableName / fileAssociationProgIdByRegion", () => {
  const source = readSource("apps/desktop/resources/installer.nsh");
  assert.equal(
    FILE_ASSOCIATION_PROG_ID_BY_REGION.cn,
    FILE_ASSOCIATION_PROG_ID_BY_REGION.global,
    "brandIdentity.ts cn/global 文件关联 ProgID 必须同值(共用安装身份)",
  );
  assert.ok(
    source.includes(`"${EXECUTABLE_NAME}"`),
    `installer.nsh 必须逐字出现 "${EXECUTABLE_NAME}"(正本 executableName;它同时是 NSIS productName 判据、旧快捷方式清理判据与文件关联归属判据)`,
  );
  assert.ok(
    source.includes(`"${FILE_ASSOCIATION_PROG_ID_BY_REGION.cn}"`),
    `installer.nsh 必须逐字出现 "${FILE_ASSOCIATION_PROG_ID_BY_REGION.cn}"(正本 cn/global fileAssociationProgIdByRegion)`,
  );
});

test("forge-third-party-notices.ts 的 mac bundle 兜底名镜像 brandIdentity.executableName", () => {
  const value = extractLiteral(
    readSource("apps/desktop/forge-third-party-notices.ts"),
    /path\.join\(buildPath, '([^']+\.app)'\)/,
    "forge-third-party-notices.ts mac bundle 兜底路径",
  );
  assert.equal(value, `${EXECUTABLE_NAME}.app`);
});

test("dev-embed-search.mjs DB_FILE_PREFIX (known gap: 仍写死上游 'cindy',不等于正本 dbFilePrefix)", () => {
  const value = extractLiteral(
    readSource("scripts/dev-embed-search.mjs"),
    /const DB_FILE_PREFIX = '([^']+)';/,
    "dev-embed-search.mjs DB_FILE_PREFIX",
  );
  assert.equal(value, "cindy");
  assert.notEqual(value, DB_FILE_PREFIX);
});

test("forge-linux.ts build-info executable 名派生自 brandExecutableName", () => {
  const source = readSource("apps/desktop/forge-linux.ts");
  assert.match(
    source,
    /import \{[^}]*\bbrandExecutableName\b[^}]*\} from '@cindy\/maker-shared\/brand-identity';/,
  );
  assert.match(
    source,
    /brandExecutableName\(region as 'global' \| 'cn' \| 'dev'\)/,
  );
});

test("linux 用户级安装脚本要求的可执行名与安装目录镜像 brandIdentity.executableName", () => {
  const installUser = readSource("apps/desktop/resources/linux/install-user.sh");
  const launchName = extractLiteral(
    installUser,
    /%s\/current\/([A-Za-z0-9_.-]+)'/,
    "install-user.sh launch 包装脚本 executable",
  );
  const identityName = extractLiteral(
    installUser,
    /\[\[ \$executable == ([A-Za-z0-9_.-]+) \]\]/,
    "install-user.sh build-info executable 断言",
  );
  const installUserPayloadDir = extractLiteral(
    installUser,
    /\.\/usr\/lib\/([a-z0-9_.-]+)/,
    "install-user.sh payload 目录",
  );

  const omarchy = readSource("apps/desktop/resources/linux/install-omarchy.sh");
  const expectedLower = EXECUTABLE_NAME.toLowerCase();
  const payloadName = extractLiteral(
    omarchy,
    new RegExp(`/usr/lib/${expectedLower}/([A-Za-z0-9_.-]+) `),
    "install-omarchy.sh 系统安装探测路径",
  );
  const pgrepName = extractLiteral(
    omarchy,
    /pgrep -u "\$\(id -u\)" -x ([A-Za-z0-9_.-]+)/,
    "install-omarchy.sh 运行中进程名",
  );
  const fieldName = extractLiteral(
    omarchy,
    /\$\{fields\[4\]\} == ([A-Za-z0-9_.-]+) \]\]/,
    "install-omarchy.sh build-info executable 断言",
  );
  const omarchyResourcesDir = extractLiteral(
    omarchy,
    /resources=\.\/usr\/lib\/([a-z0-9_.-]+)\/resources/,
    "install-omarchy.sh resources 目录",
  );

  assert.equal(installUserPayloadDir, expectedLower);
  assert.equal(omarchyResourcesDir, expectedLower);
  for (const value of [launchName, identityName, payloadName, pgrepName, fieldName]) {
    assert.equal(value, EXECUTABLE_NAME);
  }
});

const PRIMARY_SCHEME = extractLiteral(
  brandIdentitySource,
  /^\s*primaryScheme:\s*'([^']+)'/m,
  "brandIdentity.ts primaryScheme",
);
const LEGACY_SCHEMES = [
  ...extractLiteral(
    brandIdentitySource,
    /^\s*legacySchemes:\s*Object\.freeze\(\[([^\]]*)\]\)/m,
    "brandIdentity.ts legacySchemes",
  ).matchAll(/'([^']+)'/g),
].map((match) => match[1]);
const UNREGISTERED_SCHEMES = [
  ...extractLiteral(
    brandIdentitySource,
    /^\s*acceptedUnregisteredSchemes:\s*Object\.freeze\(\[([^\]]*)\]\)/m,
    "brandIdentity.ts acceptedUnregisteredSchemes",
  ).matchAll(/'([^']+)'/g),
].map((match) => match[1]);
const REGISTERED_SCHEME_HANDLERS = [PRIMARY_SCHEME, ...LEGACY_SCHEMES].map(
  (scheme) => `x-scheme-handler/${scheme}`,
);

test("linux register-desktop.sh 注册的深链 scheme 镜像 brandIdentity 的 primaryScheme + legacySchemes", () => {
  const source = readSource("apps/desktop/resources/linux/register-desktop.sh");

  const mimeType = extractLiteral(
    source,
    /'MimeType=([^'\n]+)'/,
    "register-desktop.sh desktop entry MimeType",
  );
  assert.deepEqual(
    mimeType.split(";").filter((type) => type.startsWith("x-scheme-handler/")),
    REGISTERED_SCHEME_HANDLERS,
    "register-desktop.sh 的 MimeType 深链处理器必须等于 primaryScheme + legacySchemes（顺序一致）",
  );

  const xdgArgs = extractLiteral(
    source,
    /xdg-mime default "\$desktop_id" ([^\r\n]+)/,
    "register-desktop.sh xdg-mime default 实参",
  );
  assert.deepEqual(
    xdgArgs.trim().split(/\s+/).filter((type) => type.startsWith("x-scheme-handler/")),
    REGISTERED_SCHEME_HANDLERS,
    "register-desktop.sh 的 xdg-mime default 深链处理器必须等于 primaryScheme + legacySchemes",
  );

  for (const scheme of UNREGISTERED_SCHEMES) {
    const handler = `x-scheme-handler/${scheme}`;
    assert.ok(
      !mimeType.split(";").includes(handler) && !xdgArgs.split(/\s+/).includes(handler),
      `register-desktop.sh 不得注册 ${handler}（acceptedUnregisteredSchemes 只解析不注册）`,
    );
  }
});

test("beta recovery derives Meka asset filenames and archive metadata paths from BRAND_IDENTITY", () => {
  const betaRelease = readSource("apps/desktop/src/main/betaRelease.ts");
  const betaMetadata = readSource("apps/desktop/src/main/betaReleaseMetadata.ts");
  const forge = readSource("apps/desktop/forge.config.ts");

  assert.match(betaRelease, /BRAND_IDENTITY\.cdnPrefix/);
  assert.doesNotMatch(betaRelease, /\/cindy-\$\{version\}/);
  assert.doesNotMatch(betaRelease, /-hotfix\.zip/);

  assert.match(
    forge,
    /name:\s*CINDY_EXE\.toLowerCase\(\)/,
    "Linux deb package name remains lowercased CINDY_EXE",
  );
  assert.match(
    betaMetadata,
    /\$\{BRAND_IDENTITY\.executableName\}\.app\/Contents\/Resources\/beta-recovery\.json/,
  );
  assert.match(
    betaMetadata,
    /\.\/usr\/lib\/\$\{BRAND_IDENTITY\.executableName\.toLowerCase\(\)\}\/resources\/beta-recovery\.json/,
  );
  assert.doesNotMatch(betaMetadata, /Cindy\.app\/Contents\/Resources\/beta-recovery\.json/);
  assert.doesNotMatch(betaMetadata, /\.\/usr\/lib\/cindy\/resources\/beta-recovery\.json/);
});
