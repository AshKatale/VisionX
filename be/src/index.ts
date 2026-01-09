require("dotenv").config();
import express, { Request, Response } from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";
import { BASE_PROMPT, getSystemPrompt } from "./prompts";
import { basePrompt as nodeBasePrompt } from "./defaults/node";
import { basePrompt as reactBasePrompt } from "./defaults/react";

const app = express();
app.use(cors());
app.use(express.json());

// The client gets the API key from the environment variable `GEMINI_API_KEY`.
const ai = new GoogleGenAI({
  apiKey: "AIzaSyDxIZp-Z6YRt-QlitD7Mm2GjSdwwOI1fSE"
});

if (!process.env.GEMINI_API_KEY) {
  console.warn(
    "GEMINI_API_KEY is not set. Set it in your .env file to use Gemini (the SDK will otherwise try to use Google Cloud default credentials)."
  );
}

app.post("/template", async (req: Request, res: Response) => {
  try {
    const prompt = req.body.prompt as string;

    const systemInstruction =
      "Return either node or react based on what do you think this project should be. Only return a single word either 'node' or 'react'. Do not return anything extra.";

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `${systemInstruction}\n\nUser prompt:\n${prompt}`,
    });

    const answer = (response.text ?? "").trim().toLowerCase();

    if (answer === "react") {
      res.json({
        prompts: [
          BASE_PROMPT,
          `Here is an artifact that contains all files of the project visible to you.\nConsider the contents of ALL files in the project.\n\n${reactBasePrompt}\n\nHere is a list of files that exist on the file system but are not being shown to you:\n\n  - .gitignore\n  - package-lock.json\n`,
        ],
        uiPrompts: [reactBasePrompt],
      });
      return;
    }

    if (answer === "node") {
      res.json({
        prompts: [
          `Here is an artifact that contains all files of the project visible to you.\nConsider the contents of ALL files in the project.\n\n${reactBasePrompt}\n\nHere is a list of files that exist on the file system but are not being shown to you:\n\n  - .gitignore\n  - package-lock.json\n`,
        ],
        uiPrompts: [nodeBasePrompt],
      });
      return;
    }

    res.status(403).json({ message: "You cant access this" });
  } catch (err: any) {
    console.error(err);

    const status = err?.status ?? err?.error?.status;
    const code = err?.code ?? err?.error?.code;

    if (status === "UNAVAILABLE" || code === 503) {
      res
        .status(503)
        .json({ message: "The model is overloaded. Please try again in a few seconds." });
      return;
    }

    res.status(500).json({ message: "Error calling Gemini for template classification" });
  }
});

app.post("/chat", async (req: Request, res: Response) => {
  try {
    const messages = req.body.messages as Array<{ role: string; content: any }>;

    const historyText = messages
      .map((m) => {
        const role = m.role;
        const text =
          typeof m.content === "string"
            ? m.content
            : JSON.stringify(m.content);
        return `${role}: ${text}`;
      })
      .join("\n");

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `${getSystemPrompt()}\n\nConversation so far:\n${historyText}`,
    });

    const text = response.text ?? "";

    console.log(text);

    res.json({
      response: text,
    });
  } catch (err: any) {
    console.error(err);

    const status = err?.status ?? err?.error?.status;
    const code = err?.code ?? err?.error?.code;

    if (status === "UNAVAILABLE" || code === 503) {
      res
        .status(503)
        .json({ message: "The model is overloaded. Please try again in a few seconds." });
      return;
    }

    res.status(500).json({ message: "Error calling Gemini for chat" });
  }
});

app.listen(3000);
