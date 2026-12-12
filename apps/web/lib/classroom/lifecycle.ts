import type {
  ClassroomLifecycleAction,
  ClassroomSessionStatus,
} from "@tutoros/types";

export interface ClassroomLifecycleTransition {
  status: ClassroomSessionStatus;
  startedAt?: Date;
  endedAt?: Date;
}

export function getClassroomLifecycleTransition(
  currentStatus: ClassroomSessionStatus,
  action: ClassroomLifecycleAction,
  now: Date,
): ClassroomLifecycleTransition | null {
  switch (action) {
    case "START":
      return currentStatus === "SCHEDULED"
        ? { status: "LIVE", startedAt: now }
        : null;
    case "PAUSE":
      return currentStatus === "LIVE" ? { status: "PAUSED" } : null;
    case "RESUME":
      return currentStatus === "PAUSED" ? { status: "LIVE" } : null;
    case "END":
      return currentStatus === "LIVE" || currentStatus === "PAUSED"
        ? { status: "ENDED", endedAt: now }
        : null;
    case "CANCEL":
      return currentStatus === "SCHEDULED"
        ? { status: "CANCELLED", endedAt: now }
        : null;
  }
}
