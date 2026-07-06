const fs = require("node:fs");
const path = require("node:path");

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});

async function main() {
  const token = getInput("github-token", { required: true });
  const repository = getInput("repository", { required: true });
  const issueNumber = getIssueNumber();
  const body = getBody();
  const marker = getInput("marker");
  const commentAuthor = getInput("comment-author");
  const apiUrl = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");

  const [owner, repo] = parseRepository(repository);
  const request = createGitHubClient({ apiUrl, token });

  let operation = "created";
  let comment;

  if (marker) {
    const existing = await findExistingComment(request, owner, repo, issueNumber, marker, commentAuthor);

    if (existing) {
      operation = "updated";
      comment = await request("PATCH", `/repos/${owner}/${repo}/issues/comments/${existing.id}`, {
        body,
      });
    }
  }

  if (!comment) {
    comment = await request("POST", `/repos/${owner}/${repo}/issues/${issueNumber}/comments`, {
      body,
    });
  }

  setOutput("comment-id", String(comment.id));
  setOutput("comment-url", comment.html_url || "");
  setOutput("operation", operation);
}

function getBody() {
  const body = getInput("body");
  const bodyFile = getInput("body-file");

  if (body && bodyFile) {
    throw new Error("Set either body or body-file, not both.");
  }

  if (bodyFile) {
    const filePath = path.resolve(process.cwd(), bodyFile);
    const fileBody = fs.readFileSync(filePath, "utf8");

    if (!fileBody.trim()) {
      throw new Error(`Comment body file is empty: ${bodyFile}`);
    }

    return fileBody;
  }

  if (!body || !body.trim()) {
    throw new Error("Comment body is required. Set body or body-file.");
  }

  return body;
}

function getIssueNumber() {
  const inputNumber = getInput("issue-number");

  if (inputNumber) {
    return parseIssueNumber(inputNumber);
  }

  const eventPath = process.env.GITHUB_EVENT_PATH;

  if (!eventPath) {
    throw new Error("issue-number is required when GITHUB_EVENT_PATH is unavailable.");
  }

  const event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const eventNumber = event.issue?.number || event.pull_request?.number || event.number;

  if (!eventNumber) {
    throw new Error("Unable to determine issue or pull request number from the event payload.");
  }

  return parseIssueNumber(String(eventNumber));
}

function parseIssueNumber(value) {
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid issue-number: ${value}`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid issue-number: ${value}`);
  }

  return parsed;
}

function parseRepository(repository) {
  const parts = repository.split("/");

  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository: ${repository}. Expected owner/name.`);
  }

  return parts.map(encodeURIComponent);
}

async function findExistingComment(request, owner, repo, issueNumber, marker, commentAuthor) {
  for (let page = 1; page <= 100; page += 1) {
    const comments = await request(
      "GET",
      `/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`,
    );

    const match = comments.find((comment) => {
      const authorMatches = !commentAuthor || comment.user?.login === commentAuthor;
      return authorMatches && comment.body && comment.body.includes(marker);
    });

    if (match) {
      return match;
    }

    if (comments.length < 100) {
      return undefined;
    }
  }

  throw new Error("Searched 10,000 comments without finding a terminal page.");
}

function createGitHubClient({ apiUrl, token }) {
  return async function request(method, route, body) {
    const response = await fetch(`${apiUrl}${route}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "action-create-comment",
        "x-github-api-version": "2022-11-28",
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await response.text();
    const data = parseResponseBody(text);

    if (!response.ok) {
      const message = data?.message ? `: ${data.message}` : "";
      throw new Error(`GitHub API request failed (${response.status} ${response.statusText})${message}`);
    }

    return data;
  };
}

function parseResponseBody(text) {
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function getInput(name, options = {}) {
  const key = `INPUT_${name.replace(/ /g, "_").replace(/-/g, "_").toUpperCase()}`;
  const value = process.env[key]?.trim() || "";

  if (options.required && !value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }

  return value;
}

function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;

  if (outputPath) {
    const delimiter = `ghadelimiter_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    fs.appendFileSync(outputPath, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    return;
  }

  console.log(`::set-output name=${name}::${escapeCommand(value)}`);
}

function fail(message) {
  console.error(`::error::${escapeCommand(message)}`);
  process.exitCode = 1;
}

function escapeCommand(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}
