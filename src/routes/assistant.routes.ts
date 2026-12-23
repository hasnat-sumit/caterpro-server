import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { CateringPackage } from "../types/catalog.js";
import { serializePackageList } from "./package-serialization.js";

type AssistantMessage = { role: "user" | "model"; content: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createAssistantRouter(database: Db) {
  const router = Router();

  router.post("/chat", async (request, response) => {
    if (!isRecord(request.body)) {
      response.status(400).json({ success: false, message: "Invalid assistant request" });
      return;
    }
    const { eventType, preferences, question, messages } = request.body;
    const guestCount = request.body.guestCount;
    const budget = request.body.budget;
    if (
      typeof question !== "string" || question.trim().length < 1 || question.length > 2000 ||
      (eventType !== undefined && (typeof eventType !== "string" || eventType.length > 100)) ||
      (preferences !== undefined && (typeof preferences !== "string" || preferences.length > 1000)) ||
      (guestCount !== undefined && (typeof guestCount !== "number" || !Number.isSafeInteger(guestCount) || guestCount < 1 || guestCount > 100000)) ||
      (budget !== undefined && (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 1 || budget > 100000000)) ||
      (messages !== undefined && (!Array.isArray(messages) || messages.length > 12 || !messages.every((item) => isRecord(item) && (item.role === "user" || item.role === "model") && typeof item.content === "string" && item.content.length <= 2000)))
    ) {
      response.status(400).json({ success: false, message: "Invalid assistant request details" });
      return;
    }

    const candidateFilter: Record<string, unknown> = { isPublished: true };
    const inactiveManagers = await database.collection("user")
      .find({ role: "catering_manager", banned: true })
      .project<{ _id: ObjectId }>({ _id: 1 })
      .toArray();
    candidateFilter.managerId = { $nin: inactiveManagers.map((manager) => manager._id) };
    if (typeof guestCount === "number") candidateFilter.minimumGuests = { $lte: guestCount };
    if (typeof budget === "number" && typeof guestCount === "number") candidateFilter.pricePerPerson = { $lte: Math.floor(budget / guestCount) };
    const rawPackages = await database.collection<CateringPackage>("cateringPackages")
      .find(candidateFilter)
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray();
    const packages = await serializePackageList(database, rawPackages);
    const recommendations = packages.slice(0, 8).map((item) => ({
      _id: item._id,
      name: item.name,
      description: item.description,
      category: item.category,
      images: item.images,
      pricePerPerson: item.pricePerPerson,
      minimumGuests: item.minimumGuests,
      menuItems: item.menuItems,
      ...(typeof guestCount === "number" ? { estimatedTotal: item.pricePerPerson * guestCount } : {}),
    }));

    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_MODEL;
    if (!apiKey || !model) {
      // Keep the assistant useful even before a Gemini key is configured by
      // answering from the live catalog with transparent, grounded guidance.
      const fallbackLines: string[] = [];
      if (recommendations.length > 0) {
        fallbackLines.push(
          `I found ${recommendations.length} published catering package${recommendations.length === 1 ? "" : "s"} that fit your event details. Compare the cards below for per-guest pricing, minimum guests, and menu highlights.`,
        );
      } else {
        fallbackLines.push(
          "I couldn't find a published catering package matching those event details. Try adjusting your guest count or budget, or browse the full catalog to see every available menu.",
        );
      }
      if (typeof guestCount === "number" || typeof budget === "number") {
        const details: string[] = [];
        if (typeof guestCount === "number") details.push(`${guestCount} guests`);
        if (typeof budget === "number") details.push(`a budget of BDT ${budget}`);
        fallbackLines.push(`I used ${details.join(" and ")} to filter the current catalog.`);
      }
      const lowerQuestion = question.toLowerCase();
      if (/(pay|payment|stripe|sslcommerz|after service)/.test(lowerQuestion)) {
        fallbackLines.push(
          "CaterPro is pay-after-service: you choose a package, send a booking request, the catering team confirms and completes the event, and then you pay securely online through Stripe from your booking details.",
        );
      } else if (/(book|booking|request|cancel)/.test(lowerQuestion)) {
        fallbackLines.push(
          "To book, open a package, choose “Book this package”, and share your event date, location, and guest count. Your request stays pending until the catering team confirms it, and pending requests can be cancelled from your dashboard.",
        );
      }
      response.json({
        success: true,
        message: fallbackLines.join("\n\n"),
        recommendations,
        groundedFallback: true,
      });
      return;
    }

    const catalogContext = recommendations.map((item) => ({
      id: item._id,
      name: item.name,
      category: item.category?.name ?? "Catering",
      description: item.description,
      pricePerPerson: item.pricePerPerson,
      minimumGuests: item.minimumGuests,
      menu: item.menuItems.map((menuItem) => `${menuItem.name} (${menuItem.category}): ${menuItem.description}`),
      ...(item.estimatedTotal !== undefined ? { estimatedTotal: item.estimatedTotal } : {}),
    }));
    const systemInstruction = [
      "You are CaterPro Assistant, a helpful catering guide.",
      "Answer questions about CaterPro booking and pay-after-service payment procedures using the platform facts below.",
      "For recommendations, use only the supplied package catalog. Never invent a package, price, menu item, or availability.",
      "Do not state package names or numeric prices in your answer; matching catalog cards will be shown separately by the server.",
      "If the catalog has no suitable result, say no matching published packages were found and invite the customer to adjust their budget or guest count.",
      "Keep the response concise, friendly, and clear. The booking process is: choose a package, submit event details, wait for manager confirmation, service is delivered, then pay the full amount.",
      `Customer event: ${typeof eventType === "string" ? eventType : "not specified"}.`,
      `Guest count: ${typeof guestCount === "number" ? guestCount : "not specified"}.`,
      `Total budget in BDT: ${typeof budget === "number" ? budget : "not specified"}.`,
      `Food preferences: ${typeof preferences === "string" ? preferences : "not specified"}.`,
      `Published package catalog: ${JSON.stringify(catalogContext)}.`,
    ].join("\n");
    const history: AssistantMessage[] = Array.isArray(messages)
      ? messages.filter((item): item is Record<string, unknown> => isRecord(item)).map((item) => ({ role: item.role as "user" | "model", content: item.content as string }))
      : [];
    const contents = [...history, { role: "user" as const, content: question.trim() }].map((message) => ({
      role: message.role,
      parts: [{ text: message.content }],
    }));

    try {
      const aiResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig: { temperature: 0.35, maxOutputTokens: 500 },
        }),
      });
      if (!aiResponse.ok) {
        response.status(502).json({ success: false, message: "CaterPro Assistant is temporarily unavailable" });
        return;
      }
      const result: unknown = await aiResponse.json();
      const candidateText = isRecord(result) && Array.isArray(result.candidates) && isRecord(result.candidates[0]) && isRecord(result.candidates[0].content) && Array.isArray(result.candidates[0].content.parts)
        ? result.candidates[0].content.parts.map((part) => isRecord(part) && typeof part.text === "string" ? part.text : "").join("").trim()
        : "";
      if (!candidateText) {
        response.status(502).json({ success: false, message: "CaterPro Assistant did not return a response" });
        return;
      }
      response.json({ success: true, message: candidateText, recommendations });
    } catch {
      response.status(502).json({ success: false, message: "CaterPro Assistant is temporarily unavailable" });
    }
  });

  router.get("/health", (_request, response) => response.json({ success: true, message: "CaterPro Assistant route is ready" }));
  return router;
}
