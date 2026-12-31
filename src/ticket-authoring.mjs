import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findRecord as find, requireValue as need } from "./command-arguments.mjs";
import { boundaryChecklist } from "./validation-planning.mjs";
import { preflightTicketDraft } from "./dispatch-plan.mjs";
import { fingerprint, scopePaths } from "./files.mjs";
import { readGit } from "./quality.mjs";

function destinationDirectory(root, file) {
  need(realpathSync(root) === root, "项目路径身份发生变化");
  let parent = root;
  for (const segment of file.split("/").slice(0, -1)) {
    parent = join(parent, segment);
    if (!lstatSync(parent, { throwIfNoEntry: false })) {
      try { mkdirSync(parent); } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    need(lstatSync(parent).isDirectory() && realpathSync(parent) === parent, "票面目录必须是项目内的普通目录");
  }
  return parent;
}

export function saveTicket(state, role, { requirementId, file: rawFile, markdown }) {
  const requirement = find(state.requirements, requirementId);
  need(role?.kind === "controller" && role.projectId === requirement.projectId, "仅本项目主控可保存批准需求的新票面");
  const project = find(state.projects, role.projectId);
  const [file] = scopePaths([rawFile]);
  need(/\.md$/i.test(file) && !/[<>"|\x00-\x1f]/.test(file) &&
    file.split("/").every(segment => !/[. ]$/.test(segment) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)),
    "请选择项目内的新 Markdown 票面路径");
  need(typeof markdown === "string" && markdown.trim() && !markdown.includes("\0") && Buffer.byteLength(markdown) <= 128 * 1024,
    "票面须为 128 KiB 以内的非空 UTF-8 Markdown 文本");

  const { key, warnings } = preflightTicketDraft(state, project, { file, text: markdown }, requirement);
  // A tracked deletion is user work too. Never restore it via the authoring API.
  need(!readGit(project.root, ["ls-files", "--", `:(icase,literal)${file}`]).trim(), "所选路径已被 Git 跟踪，请为新票选择新文件");
  const parent = destinationDirectory(project.root, file);
  const destination = join(project.root, file);
  const bytes = Buffer.from(markdown, "utf8");
  const existing = lstatSync(destination, { throwIfNoEntry: false });
  if (existing) {
    need(existing.isFile() && existing.size === bytes.length && readFileSync(destination).equals(bytes), "票面路径已有不同内容，请选择新文件");
  } else {
    const temporary = join(parent, `.lingflow-ticket-${randomUUID()}.tmp`);
    writeFileSync(temporary, bytes, { flag: "wx" });
    try {
      need(realpathSync(dirname(destination)) === parent, "票面目录身份发生变化");
      // Publish complete bytes atomically and fail if another writer took the path.
      linkSync(temporary, destination);
    } finally {
      unlinkSync(temporary);
    }
  }
  return { state: "saved", key, file, digest: fingerprint(project.root, [file], [], undefined, { eol: "raw" }),
    validationScope: "ticket-contract", warnings,
    ...(requirement.validationVersion===1 && requirement.testMode && boundaryChecklist(markdown,requirement,requirement.text)) };
}
