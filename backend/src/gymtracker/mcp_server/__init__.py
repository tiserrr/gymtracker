"""The MCP server at `/mcp`, through which people's own AI agents reach their data (ADR 0009).

The official `mcp` package speaks the protocol. This package decides who gets in (`auth.py`), lets
tools reach the data (`calls.py`) and keeps a line of every call for the person (`activity.py`).
"""
