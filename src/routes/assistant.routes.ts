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

    const inactiveManagers = await database.collection("user")
      .find({ role: "catering_manager", banned: true })
      .project<{ _id: ObjectId }>({ _id: 1 })
      .toArray();
    const baseFilter: Record<string, unknown> = {
      isPublished: true,
      managerId: { $nin: inactiveManagers.map((manager) => manager._id) },
    };
    if (typeof guestCount === "number") baseFilter.minimumGuests = { $lte: guestCount };
    const perGuestBudget = typeof budget === "number" && typeof guestCount === "number"
      ? Math.floor(budget / guestCount)
      : null;
    const packagesCollection = database.collection<CateringPackage>("cateringPackages");

    let rawPackages = await packagesCollection
      .find(perGuestBudget === null ? baseFilter : { ...baseFilter, pricePerPerson: { $lte: perGuestBudget } })
      .sort(perGuestBudget === null ? { createdAt: -1 } : { pricePerPerson: -1 })
      .limit(40)
      .toArray();
    // Nothing fits the budget: offer the closest real packages above it so the
    // customer sees honest alternatives instead of an empty answer.
    let withinBudget = true;
    if (!rawPackages.length && perGuestBudget !== null) {
      withinBudget = false;
      rawPackages = await packagesCollection
        .find({ ...baseFilter, pricePerPerson: { $gt: perGuestBudget } })
        .sort({ pricePerPerson: 1 })
        .limit(3)
        .toArray();
    }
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
      withinBudget,
      ...(typeof guestCount === "number" ? { estimatedTotal: item.pricePerPerson * guestCount } : {}),
    }));

    function groundedFallback() {
      const lines: string[] = [];
      if (recommendations.length > 0 && withinBudget) {
        lines.push(
          `I found ${recommendations.length} published catering package${recommendations.length === 1 ? "" : "s"} that fit your event details. Compare the cards below for per-guest pricing, minimum guests, and menu highlights.`,
        );
      } else if (recommendations.length > 0) {
        const cheapest = recommendations[0];
        lines.push(
          `No published package fits a budget of about BDT ${perGuestBudget} per guest. The closest option is ${cheapest.name} at BDT ${cheapest.pricePerPerson} per guest${cheapest.estimatedTotal !== undefined ? ` (about BDT ${cheapest.estimatedTotal} in total)` : ""}. The cards below show the nearest alternatives — you could raise the budget slightly or reduce the guest count.`,
        );
      } else {
        lines.push(
          "I couldn't find a published catering package matching those event details. Try adjusting your guest count or budget, or browse the full catalog to see every available menu.",
        );
      }
      if (typeof guestCount === "number" || typeof budget === "number") {
        const details: string[] = [];
        if (typeof guestCount === "number") details.push(`${guestCount} guests`);
        if (typeof budget === "number") details.push(`a budget of BDT ${budget}`);
        lines.push(`I used ${details.join(" and ")} to filter the current catalog.`);
      }
      const lowerQuestion = String(question).toLowerCase();
      if (/(pay|payment|stripe|after service)/.test(lowerQuestion)) {
        lines.push(
          "With CaterPro you choose a package and send a booking request. Once the catering team confirms it, you can pay securely online through Stripe from your booking details: in advance, or after the event is completed. Either way it is one full payment, never negotiated.",
        );
      } else if (/(book|booking|request|cancel)/.test(lowerQuestion)) {
        lines.push(
          "To book, open a package, choose “Book this package”, and share your event date, location, and guest count. Your request stays pending until the catering team confirms it, and pending requests can be cancelled from your dashboard.",
        );
      }
      response.json({ success: true, message: lines.join("\n\n"), recommendations, groundedFallback: true });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_MODEL;
    if (!apiKey || !model) {
      groundedFallback();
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
      "You are CaterPro Assistant, a helpful catering guide for an online catering marketplace in Bangladesh.",
      "Answer questions about CaterPro booking and payment procedures using the platform facts below.",
      "For recommendations, use only the supplied package catalog. Never invent a package, price, menu item, discount, or availability.",
      "You may mention package names, prices per person, and estimated totals, but only exactly as given in the catalog.",
      "When suggesting menu combinations, only combine dishes that appear in the supplied menus.",
      withinBudget
        ? "The catalog below contains packages that fit the customer's budget and guest count (when given)."
        : `No package fits the customer's budget of about BDT ${perGuestBudget} per guest. The catalog below lists the closest packages ABOVE budget: say so clearly, give the price difference, and suggest raising the budget or reducing guests.`,
      "If the catalog is empty, say no matching published packages were found and invite the customer to adjust their budget or guest count.",
      "Platform facts: the customer picks a package and submits event date, location, guest count, and special requirements. The total is the fixed price per person multiplied by the guest count and is calculated by CaterPro, not negotiated. The catering manager accepts or rejects the request; accepted bookings become Confirmed, then move through Preparation, In Progress, and Completed. Payment is one full online payment through Stripe (no partial payments). The customer can pay in advance any time after the booking is Confirmed, or after the event is Completed; the booking shows Paid once the payment is verified. Pending requests can be cancelled from the customer dashboard. Customers can leave a review after a completed event.",
      "Keep answers concise (under 180 words), friendly, and well structured. Use plain text with short bullet lists where helpful. Currency is BDT.",
      `Customer event: ${typeof eventType === "string" && eventType ? eventType : "not specified"}.`,
      `Guest count: ${typeof guestCount === "number" ? guestCount : "not specified"}.`,
      `Total budget in BDT: ${typeof budget === "number" ? budget : "not specified"}.`,
      `Food preferences: ${typeof preferences === "string" && preferences ? preferences : "not specified"}.`,
      `Published package catalog: ${JSON.stringify(catalogContext)}.`,
    ].join("\n");
    const history: AssistantMessage[] = Array.isArray(messages)
      ? messages.filter((item): item is Record<string, unknown> => isRecord(item)).map((item) => ({ role: item.role as "user" | "model", content: item.content as string }))
      : [];
    const contents = [...history, { role: "user" as const, content: question.trim() }].map((message) => ({
      role: message.role,
      parts: [{ text: message.content }],
    }));

    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      // Thinking models spend part of this budget on reasoning before the answer.
      generationConfig: { temperature: 0.35, maxOutputTokens: 4096 },
    });
    const callGemini = (modelName: string) => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: requestBody,
        signal: AbortSignal.timeout(25_000),
      },
    );
    // Busy, rate-limited, or retired models get one retry on a lighter backup model.
    const backupModel = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";
    const shouldRetry = (status: number) => status === 404 || status === 429 || status >= 500;

    try {
      let aiResponse = await callGemini(model);
      if (!aiResponse.ok && shouldRetry(aiResponse.status) && backupModel && backupModel !== model) {
        console.warn(`Gemini model ${model} returned ${aiResponse.status}; retrying with ${backupModel}`);
        aiResponse = await callGemini(backupModel);
      }
      if (!aiResponse.ok) {
        console.warn(`Gemini request failed with status ${aiResponse.status}; using catalog fallback`);
        groundedFallback();
        return;
      }
      const result: unknown = await aiResponse.json();
      const candidateText = isRecord(result) && Array.isArray(result.candidates) && isRecord(result.candidates[0]) && isRecord(result.candidates[0].content) && Array.isArray(result.candidates[0].content.parts)
        ? result.candidates[0].content.parts
          .map((part) => isRecord(part) && typeof part.text === "string" && part.thought !== true ? part.text : "")
          .join("")
          .trim()
        : "";
      if (!candidateText) {
        groundedFallback();
        return;
      }
      response.json({ success: true, message: candidateText, recommendations });
    } catch (error) {
      console.warn("Gemini request error; using catalog fallback:", error instanceof Error ? error.message : error);
      groundedFallback();
    }
  });

  router.get("/health", (_request, response) => response.json({ success: true, message: "CaterPro Assistant route is ready" }));
  return router;
}
