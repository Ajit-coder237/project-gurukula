import { prisma } from "@tutoros/db/client";

export async function synchronizeCourseIngestionStatus(courseId: string) {
  const materials = await prisma.courseMaterial.findMany({
    where: { courseId },
    select: { ingestionStatus: true },
  });

  let status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" = "PENDING";

  if (
    materials.some(
      (material) =>
        material.ingestionStatus === "PENDING" ||
        material.ingestionStatus === "PROCESSING",
    )
  ) {
    status = "PROCESSING";
  } else if (
    materials.some((material) => material.ingestionStatus === "COMPLETED")
  ) {
    status = "COMPLETED";
  } else if (
    materials.some((material) => material.ingestionStatus === "FAILED")
  ) {
    status = "FAILED";
  }

  await prisma.course.update({
    where: { id: courseId },
    data: { ingestionStatus: status },
  });
}
