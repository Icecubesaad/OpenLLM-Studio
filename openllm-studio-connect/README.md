# OpenLLM-Studio Connect

Bridge VSCode with OpenLLM-Studio for seamless local LLM model management and agentic coding workflows.

## Features

- **Server Health Monitoring**: Real-time connection status with automatic reconnection
- **Model Discovery**: Browse and select from locally available LLM models
- **Role-Based Assignment**: Configure separate models for chat, autocomplete, and agent tasks
- **Continue.dev Integration**: Automatic configuration of Continue.dev extension
- **Agentic Mode**: One-click activation of autonomous coding workflows with structured system prompts

## Requirements

- VSCode 1.85.0 or later
- [OpenLLM-Studio](https://github.com/yourusername/openllm-studio) desktop application
- (Optional) [Continue.dev](https://continue.dev) extension for agentic coding features

## Installation

### From Source

1. Clone this repository
2. Run `npm install` to install dependencies
3. Run `npm run compile` to build the extension
4. Press F5 to launch Extension Development Host

### From VSIX

1. Download the latest `.vsix` file from releases
2. In VSCode, run `Extensions: Install from VSIX...` command
3. Select the downloaded file

## Usage

### Basic Setup

1. Launch OpenLLM-Studio desktop application
2. Open the OpenLLM-Studio sidebar in VSCode (robot icon in activity bar)
3. Wait for connection status to show "Connected to OpenLLM-Studio ✅"
4. Select models for each role (Chat, Autocomplete, Agent)

### Agentic Mode

1. Ensure an Agent Model is selected
2. Ensure OpenLLM-Studio server is running
3. Click "🚀 Start Agentic Mode"
4. Continue.dev chat panel will open with configured agent model

The agent uses a structured system prompt that enforces:
- Step-by-step planning before code generation
- Self-critique after each code block
- Loop prevention (halts after 3 consecutive tool uses without file changes)
- Minimal, targeted edits over full rewrites
- Automatic test generation when test frameworks are detected

## Configuration

The extension automatically manages the following keys in `~/.continue/config.json`:
- `models`: Chat model configuration
- `tabAutocompleteModel`: Autocomplete model configuration
- `systemMessage`: Agentic system prompt (when agent model is assigned)

All other configuration keys are preserved.

## Development

### Build Commands

```bash
# Build extension host
npm run compile

# Build WebView
npm run build:webview

# Watch mode (both)
npm run watch

# Package extension
npm run package
```

### Project Structure

```
openllm-studio-connect/
├── src/
│   ├── extension/          # Extension host (Node.js)
│   │   ├── extension.ts    # Activation entry point
│   │   ├── HealthPoller.ts
│   │   ├── ModelListFetcher.ts
│   │   ├── ConfigWriter.ts
│   │   ├── SidebarViewProvider.ts
│   │   └── agentSystemPrompt.ts
│   ├── webview/            # WebView UI (React)
│   │   ├── index.tsx
│   │   ├── App.tsx
│   │   └── components/
│   └── shared/             # Shared types
│       └── types.ts
├── dist/                   # Build output
├── package.json
├── tsconfig.json
├── tsconfig.webview.json
└── esbuild.js
```

### Testing

See `test-plan.md` for comprehensive manual testing checklist.

## Troubleshooting

### "Server not running" message

- Ensure OpenLLM-Studio desktop app is running
- Check that the server is listening on `http://localhost:11434`
- Click "Refresh" button to retry connection

### "No models found" message

- Download models in OpenLLM-Studio desktop app first
- Click "Refresh" button after downloading models

### "Continue.dev extension not installed" warning

- Install Continue.dev extension from VSCode marketplace
- Reload VSCode after installation

### Config write errors

- Check file permissions for `~/.continue/` directory
- Ensure sufficient disk space
- Check VSCode output panel for detailed error messages

## License

MIT

## Contributing

Contributions welcome! Please read CONTRIBUTING.md for guidelines.

## Support

- Report issues: [GitHub Issues](https://github.com/yourusername/openllm-studio-connect/issues)
- Documentation: [Wiki](https://github.com/yourusername/openllm-studio-connect/wiki)
