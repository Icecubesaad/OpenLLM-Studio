# OpenLLM-Studio Connect - Test Plan

## Build Verification ✅

- [x] Extension host compiles (`npm run compile`)
- [x] WebView compiles (`npm run build:webview`)
- [x] Output files created (`dist/extension.js`, `dist/webview.js`)
- [x] No TypeScript diagnostics errors

## Manual Testing Checklist

### 1. Extension Activation
- [ ] Extension activates without errors in Extension Development Host (F5)
- [ ] Sidebar appears in activity bar with robot icon
- [ ] Sidebar opens when clicked

### 2. Server Health Detection
- [ ] With server stopped: Shows "Server not running" with red dot
- [ ] "Open OpenLLM-Studio" button appears when disconnected
- [ ] Button shows information message when clicked
- [ ] Start OpenLLM-Studio server
- [ ] Status updates to "Connected to OpenLLM-Studio ✅" with green dot
- [ ] Status updates automatically without reload

### 3. Model Discovery
- [ ] Loading indicator appears when fetching models
- [ ] Models populate in all three dropdowns
- [ ] "Select a model…" placeholder shows when no model selected
- [ ] Refresh button re-fetches models
- [ ] With no models: Shows "No models found" message
- [ ] With server error: Shows error message with HTTP status code

### 4. Model Role Assignment
- [ ] Select chat model → persists across reload
- [ ] Select autocomplete model → persists across reload
- [ ] Select agent model → persists across reload
- [ ] Model selections trigger config write
- [ ] "Continue.dev configured ✅" notification appears for 3 seconds

### 5. Agentic Mode
- [ ] "Start Agentic Mode" button visible when inactive
- [ ] Click without agent model → shows warning "Please select an Agent Model first"
- [ ] Stop server, click start → shows warning "OpenLLM-Studio is not running"
- [ ] With agent model + server connected → writes config
- [ ] With Continue.dev installed → opens Continue.dev chat panel
- [ ] Without Continue.dev → shows warning "Continue.dev extension not installed"
- [ ] Status shows "Agentic Mode Active 🤖" badge
- [ ] "Stop Agentic Mode" button appears when active
- [ ] Click stop → status resets

### 6. Config File Validation
- [ ] Check `~/.continue/config.json` exists after model selection
- [ ] Chat model appears in `models` array with correct structure
- [ ] Autocomplete model appears in `tabAutocompleteModel`
- [ ] Agent model triggers `systemMessage` with agentic prompt
- [ ] Existing config keys are preserved
- [ ] Config is valid JSON

### 7. Error Handling
- [ ] Server timeout handled gracefully
- [ ] Invalid JSON in config handled gracefully
- [ ] Missing Continue.dev handled with warning
- [ ] Network errors show appropriate messages

## Integration Tests

### Health Poller
- [ ] Polls every 10 seconds when disconnected
- [ ] Stops polling on deactivate
- [ ] Only triggers callback on status transitions

### Model Fetcher
- [ ] Returns empty array for empty models response
- [ ] Throws FetchError with status code on non-200
- [ ] Handles timeout correctly

### Config Writer
- [ ] Creates ~/.continue/ directory if missing
- [ ] Writes atomically (temp file + rename)
- [ ] Preserves unmanaged config keys
- [ ] Handles write errors gracefully

## Performance Tests
- [ ] Extension activates in < 3 seconds
- [ ] Health check completes in < 5 seconds
- [ ] Model fetch completes in < 5 seconds
- [ ] Config write completes in < 1 second
- [ ] UI remains responsive during operations

## Accessibility
- [ ] All buttons have clear labels
- [ ] Status indicators use both color and text
- [ ] Dropdowns have labels
- [ ] Error messages are clear and actionable

## Cross-Platform
- [ ] Works on Windows
- [ ] Works on macOS
- [ ] Works on Linux
- [ ] Config path resolves correctly on all platforms

## Notes
- Testing requires OpenLLM-Studio desktop app running on localhost:11434
- Testing with Continue.dev requires Continue.dev extension installed
- All manual tests should be performed in Extension Development Host (F5)
