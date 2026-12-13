import z from "zod";

export const preSignedUrlQuery = z.object({
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
});

export const createTaskInput = z.object({
    options: z.array(z.object({
        imageUrl: z.string()
    })).min(2),
    title: z.string().optional(),
    signature: z.string(),
    maxSubmissions: z.coerce.number().int().min(1).max(1000).default(100),
    totalBudgetSol: z.coerce.number().min(0.001).max(100).default(1),
});

export const createSubmissionInput = z.object({
    taskId: z.coerce.number(),
    optionId: z.coerce.number(),
});

export const getTaskSubmissions = z.object({
    taskId:z.coerce.number()
})
 