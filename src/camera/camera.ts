import * as path from "node:path";
import * as fs from "node:fs";
import { cameraParameters, composeCameraRequest, type SceneReader } from "./camera-composition";
import { InputError, generateForPlugin, type CameraConfig, type StellaHost } from "./plugin";
import { readPersonaVisualStyle } from "./persona-style";

export const CAMERA_API_VERSION = 1;
export { type CameraConfig, type SceneReader, InputError };

export interface CameraContext {
  agentId?: string;
  workspaceDir?: string;
  sessionKey?: string;
  senderIsOwner?: boolean;
  messageChannel?: string;
  inputProvenance?: { kind: string };
  memoryAudience?: { kind: string; agentId?: string };
  assertMemoryAudienceCurrent?: () => void;
  assertInvocationCurrent?: () => void;
  sandboxed?: boolean;
  backgroundRun?: unknown;
  memoryFlush?: unknown;
}

export interface CameraHost<C> extends StellaHost<C> {
  runtime: StellaHost<C>["runtime"] & {
    channel: { media: {
      saveMediaBuffer(data: Buffer, mime: string, subdir: string, maxBytes?: number): Promise<{ path: string }>;
    } };
  };
}

function failure(code: string, stage: string, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    details: { ok: false, code, stage, sourceReply: { text } },
  };
}

function boundOwner(ctx: CameraContext, ids: readonly string[]) {
  const key = ctx.sessionKey;
  const id = ctx.agentId;
  if (!key || !id || !ids.includes(id) || !key.startsWith("agent:" + id + ":") ||
      ctx.sandboxed || ctx.backgroundRun || ctx.memoryFlush || ctx.senderIsOwner === false ||
      /:(?:group|channel|cron|subagent|automation):/i.test(key) ||
      (ctx.inputProvenance && ctx.inputProvenance.kind !== "external_user")) return false;
  if (ctx.memoryAudience) {
    if (ctx.memoryAudience.kind !== "owner-private" || ctx.memoryAudience.agentId !== id || !ctx.assertMemoryAudienceCurrent) return false;
    ctx.assertMemoryAudienceCurrent();
    return true;
  }
  return ctx.senderIsOwner === true && ctx.messageChannel === "webchat";
}

/** One registration owner supplies the optional, session-bound Her read adapter. */
export function createSelfieTool<C>(
  api: CameraHost<C>, ctx: CameraContext, listAgentIds: (config: C) => readonly string[],
  camera: CameraConfig, read?: SceneReader,
) {
  return {
    name: "stella_selfie",
    label: "Stella Selfie",
    catalogMode: "direct-only" as const,
    canDeliverSourceReply: true,
    description: [
      "Take and send ONE photo of yourself with your authorized avatar, only on a private user request. No exec or image_generate. Use this alone as the FINAL tool step. Do not send the image again.",
      read ? "Current photo only needs mode. For a changed scene, finish timeline_transition first. For a recalled moment use history and historyQuery. For imagination use creative, city and setting."
        : "Standalone mode has no access to current events. Supply an explicitly requested setting for an independent photo.",
    ].join(" "),
    parameters: cameraParameters,
    async execute(_id: string, params: unknown, signal?: AbortSignal) {
      let stage = "permission";
      try {
        const agentId = ctx.agentId;
        const ids = listAgentIds(api.config);
        if (!agentId || !boundOwner(ctx, ids) || !ctx.workspaceDir) {
          return failure("NOT_AUTHORIZED", stage, "请在已授权的本人私聊中请求拍照。");
        }
        const workspace = fs.realpathSync(api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId));
        if (workspace !== fs.realpathSync(path.resolve(ctx.workspaceDir))) {
          return failure("WORKSPACE_MISMATCH", stage, "当前会话与角色工作区不匹配。");
        }
        ctx.assertInvocationCurrent?.();
        signal?.throwIfAborted();
        stage = "scene";
        const shot = await composeCameraRequest(params, read, readPersonaVisualStyle(workspace).aesthetic_bias);
        signal?.throwIfAborted();
        ctx.assertInvocationCurrent?.();
        ctx.assertMemoryAudienceCurrent?.();
        stage = "generate";
        const result = await generateForPlugin(api, { listAgentIds, camera }, { ...shot.image, agentId });
        if (!result.ok) {
          const { code, stage: failedAt, actionHint } = result.error;
          const text = failedAt === "generate" ? "图片生成未能完成，未自动重拍。" : "拍照准备失败。";
          return failure(code, failedAt, text + (actionHint ?? ""));
        }
        stage = "save";
        const { buffer, mimeType } = result.image;
        const saved = await api.runtime.channel.media.saveMediaBuffer(buffer, mimeType, "outbound", buffer.length);
        if (!saved.path) throw new Error("No saved image");
        const sourceReply = {
          ...(shot.caption && { text: shot.caption }),
          mediaUrls: [saved.path],
          attachments: [{ type: "image" as const, mediaUrl: saved.path, mimeType, sizeBytes: buffer.length }],
        };
        return {
          content: [{ type: "text" as const, text: "Image prepared for the current conversation." }],
          details: { ok: true, mode: shot.mode, intent: shot.intent, eventId: shot.eventId, sourceReply },
        };
      } catch (error) {
        if (error instanceof InputError) return failure(error.code, stage, error.message);
        if (stage === "save") return failure("SAVE_FAILED", stage, "照片已生成，但保存失败，未自动重拍。");
        return failure("PHOTO_FAILED", stage, "拍照未完成，未自动重拍。");
      }
    },
  };
}
