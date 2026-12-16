// FILE: projectDelete.ts
// Purpose: Removes a project locally only after the server accepts its deletion.
// Exports: deleteProjectFromClient

import type { NativeApi, ProjectId, ThreadId } from "@synara/contracts";

import { newCommandId } from "./utils";

interface DeleteProjectFromClientInput {
  api: Pick<NativeApi["orchestration"], "dispatchCommand">;
  projectId: ProjectId;
  expectedThreadIds?: readonly ThreadId[];
  removeDeletedProjectFromClientState: (projectId: ProjectId) => void;
}

export async function deleteProjectFromClient(input: DeleteProjectFromClientInput): Promise<void> {
  await input.api.dispatchCommand({
    type: "project.delete",
    commandId: newCommandId(),
    projectId: input.projectId,
    ...(input.expectedThreadIds ? { expectedThreadIds: input.expectedThreadIds } : {}),
  });
  input.removeDeletedProjectFromClientState(input.projectId);
}
