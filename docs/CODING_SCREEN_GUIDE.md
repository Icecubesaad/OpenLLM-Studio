# Coding Screen Guide

## Overview

The Coding Screen in OpenLLM Studio provides an integrated development environment with an AI coding agent that can autonomously write, edit, and manage code in your projects.

## Key Features

### 🤖 Autonomous AI Agent
- **Smart Code Generation**: Creates complete, production-ready code
- **Context-Aware Editing**: Understands your project structure and coding patterns
- **Multi-Step Planning**: Breaks down complex tasks into logical steps
- **Error Recovery**: Handles failures gracefully and provides clear feedback

### 📁 File Management
- **File Explorer**: Browse and manage your project files
- **Multi-Tab Editor**: Work with multiple files simultaneously
- **Diff Viewer**: Review changes before accepting them
- **Auto-Save**: Changes are tracked and can be saved with Ctrl+S

### 💻 Integrated Terminal
- **Cross-Platform**: Supports PowerShell, CMD, Git Bash (Windows), Bash, Zsh (macOS/Linux)
- **Multiple Sessions**: Create and manage multiple terminal instances
- **Command Execution**: Agent can run commands with your approval

### 🎨 Modern UI
- **Dark Theme**: Easy on the eyes for long coding sessions
- **Resizable Panels**: Customize your workspace layout
- **Keyboard Shortcuts**: Efficient navigation and actions
- **Real-Time Feedback**: See agent progress with live updates

## Getting Started

### 1. Open a Project
Click "Open a project" or select from recent projects to get started.

### 2. Chat with the Agent
Use natural language to describe what you want to build:
- "Create a React component for a user profile card"
- "Add error handling to the API calls"
- "Refactor this function to use async/await"

### 3. Review Changes
The agent will show you proposed changes in a diff view. You can:
- **Accept**: Apply the changes to your file
- **Reject**: Discard the changes
- **Accept All**: Apply all pending changes at once

### 4. Run Commands
When the agent needs to run commands (npm install, tests, etc.), you'll be prompted to approve them for security.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+S` / `Cmd+S` | Save current file |
| `Ctrl+\`` / `Cmd+\`` | Toggle terminal |
| `Alt+Z` | Toggle word wrap |

## Agent Capabilities

### File Operations
- **read_file**: Read file contents
- **write_file**: Create new files
- **edit_file**: Modify existing files
- **delete_path**: Remove files or directories
- **rename_path**: Rename files or directories
- **create_directory**: Create new folders
- **list_directory**: Browse directory contents

### Code Operations
- **search_code**: Find code patterns using regex
- **run_command**: Execute shell commands (with approval)

### Task Completion
- **attempt_completion**: Mark task as complete with summary

## Best Practices

### For Best Results
1. **Be Specific**: Provide clear, detailed requirements
2. **One Task at a Time**: Break complex projects into smaller tasks
3. **Review Changes**: Always review diffs before accepting
4. **Provide Context**: Mention relevant files or patterns in your project

### Security
- **Command Approval**: Always review commands before allowing execution
- **File Operations**: Destructive operations (delete, rename) require approval
- **Workspace Isolation**: Agent only operates within your project folder

## Tips & Tricks

### Working with Large Files
- The agent will create a skeleton first, then add details incrementally
- This prevents overwhelming the context window

### Handling Errors
- If the agent makes a mistake, simply describe the issue
- The agent will read the file and fix the problem

### Project Structure
- The agent understands common project patterns (React, Node.js, Python, etc.)
- It will match your existing code style and conventions

### Terminal Integration
- Use the terminal to run your app while the agent works
- The agent can execute commands for you (npm install, git operations, etc.)

## Troubleshooting

### Agent Not Responding
- Check that a model is selected in the dropdown
- Ensure the model is loaded in the Models page
- Try stopping and restarting the agent

### File Changes Not Appearing
- Make sure you've accepted the changes in the diff viewer
- Check that the file isn't open in another editor
- Refresh the file explorer if needed

### Terminal Issues
- Verify the correct shell is selected for your platform
- Check that the shell is installed and in your PATH
- Try creating a new terminal session

## Advanced Features

### Session Management
- Create multiple chat sessions for different tasks
- Sessions are automatically saved
- Rename sessions for better organization
- Delete old sessions to clean up

### Streaming Writes
- Watch files being created in real-time
- See content appear as the agent writes
- Provides immediate feedback on progress

### Context Awareness
- Agent sees your project structure
- Understands file relationships
- Maintains context across multiple operations

## Comparison with Other Tools

### vs. GitHub Copilot
- **Autonomous**: Completes entire tasks, not just suggestions
- **Multi-File**: Works across your entire project
- **Local**: Runs on your machine with your models

### vs. Cursor
- **Open Source**: Full control over the codebase
- **Model Choice**: Use any local model you prefer
- **Privacy**: Your code never leaves your machine

### vs. Hermes Agent
- **Integrated**: Built into the IDE, not a separate tool
- **Visual**: Rich UI with diff viewing and file management
- **Focused**: Specialized for coding tasks

## Future Enhancements

Planned features for upcoming releases:
- Multi-agent collaboration
- Code review mode
- Test generation
- Documentation generation
- Git integration
- Workspace templates
- Custom agent behaviors

## Feedback

Found a bug or have a suggestion? Please open an issue on our GitHub repository.

---

**Version**: 0.1.0  
**Last Updated**: 2026-05-07
