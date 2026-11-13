class ApiError(Exception):
    """Raised by services; the Flask layer turns it into {"error": {...}} JSON."""

    def __init__(self, status: int, code: str, message: str, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra

    def to_dict(self):
        return {"error": {"code": self.code, "message": self.message, **self.extra}}
