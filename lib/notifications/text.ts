import type { Notification } from "@/lib/db/schema";

type Type = Notification["type"];

export type NotificationParts = {
  actor: string | null;
  verb: string;
  object: string | null;
};

/**
 * One sentence per notification, split so the UI can emphasize the actor and the entry title:
 * "Amara Okafor" + "commented on" + "Low-cost spectrometer".
 */
export function describeNotification(n: {
  type: Type;
  actorName: string | null;
  entryTitle: string | null;
  entryKind?: string | null;
  data?: Record<string, unknown>;
}): NotificationParts {
  const actor = n.actorName;
  const title = n.entryTitle;
  const message = typeof n.data?.message === "string" ? n.data.message : null;
  switch (n.type) {
    case "comment":
      return { actor, verb: "commented on", object: title ?? "your entry" };
    case "reply":
      return { actor, verb: "replied to your comment on", object: title ?? "an entry" };
    case "mention":
      return { actor, verb: "mentioned you in", object: title ?? "an entry" };
    case "signal":
      return { actor, verb: "signaled", object: title ?? "your entry" };
    case "follow":
      return { actor, verb: "started following you", object: null };
    case "invitee_joined":
      return { actor, verb: "joined the network from your invitation", object: null };
    case "project_update":
      return { actor, verb: "posted an update to", object: title ?? "a project you watch" };
    case "answer_accepted":
      return { actor, verb: "accepted your answer on", object: title ?? "an ask" };
    case "collaborator_added":
      return { actor, verb: "added you as a collaborator on", object: title ?? "a project" };
    case "remix":
      return { actor, verb: "remixed your project into", object: title ?? "a new project" };
    case "weekend_win": {
      const rank = typeof n.data?.rank === "number" ? n.data.rank : 0;
      const place = rank === 1 ? "first" : rank === 2 ? "second" : rank === 3 ? "third" : "among the first";
      const theme = typeof n.data?.theme === "string" ? n.data.theme : null;
      return { actor: null, verb: "Your project took " + place + " place in the Build Weekend", object: theme };
    }
    case "moderation":
      if (message) return { actor: null, verb: message, object: null };
      return title
        ? { actor: null, verb: "A moderator reviewed", object: title }
        : { actor: null, verb: "There is a moderation update on your account", object: null };
  }
}

export function plainSentence(parts: NotificationParts) {
  return [parts.actor, parts.verb, parts.object].filter(Boolean).join(" ");
}

/** In-app path a notification leads to. */
export function notificationHref(n: {
  type: Type;
  entryId: string | null;
  actorHandle: string | null;
  commentId?: string | null;
}): string {
  switch (n.type) {
    case "follow":
    case "invitee_joined":
      return n.actorHandle ? `/u/${n.actorHandle}` : "/invites";
    case "comment":
    case "reply":
    case "mention":
    case "answer_accepted":
      if (!n.entryId) return "/home";
      return n.commentId ? `/e/${n.entryId}#c-${n.commentId}` : `/e/${n.entryId}#discussion`;
    default:
      return n.entryId ? `/e/${n.entryId}` : n.type === "moderation" ? "/settings" : "/home";
  }
}
