import type { Metadata } from "next";
import { ProfileForm } from "@/components/settings/profile-form";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { currentAvatar, listOwnProjects } from "@/lib/identity/settings-data";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfileSettingsPage() {
  const viewer = await requireActiveMember();
  const db = await getDb();
  const [projects, avatar] = await Promise.all([listOwnProjects(db, viewer.id), currentAvatar(db, viewer.avatarUploadId)]);

  return (
    <ProfileForm
      initial={{
        bio: viewer.bio ?? "",
        location: viewer.location ?? "",
        pronouns: viewer.pronouns ?? "",
        links: viewer.links.map((l) => ({ label: l.label, url: l.url })),
        currentProjectId: projects.some((p) => p.id === viewer.currentProjectId) ? viewer.currentProjectId : null,
        avatar: avatar ? { id: avatar.id, url: avatar.url } : null,
      }}
      projects={projects}
    />
  );
}
