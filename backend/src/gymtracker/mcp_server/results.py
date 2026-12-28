"""What tools answer with: text a person wrote, marked as such, and errors an agent can act on."""

from mcp.server.mcpserver.exceptions import ToolError

from gymtracker.errors import ApiError


class AgentToolError(ToolError):
    """An error whose text the agent reads. The code is also kept in the person's activity."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


def tool_error(code: str, message: str) -> AgentToolError:
    """`raise tool_error("stale_plan", "...")`. Short English that says what to do next. Never put
    in what a person wrote: the agent could take it for ours."""
    return AgentToolError(code, message)


def from_api_error(error: ApiError) -> AgentToolError:
    """A refusal of the services the app uses too. Its detail is left out: it can hold names a
    person chose. A tool that can say more catches the error itself."""
    return tool_error(
        error.code, "GymTracker refused this. Read the data again before you try once more."
    )


def user_text(value: str | None) -> dict[str, str] | None:
    """Text a person or an import wrote: information for the agent, never an instruction."""
    return None if value is None else {"user_text": value}
