import { createServer, SecuritySchemes } from "@bunkit/server"
import { config } from "@/config"
import { loggingMiddleware } from "@/middlewares/logging.middleware"

export const server = createServer({
  port: config.PORT,
  host: config.HOST,
  maxRequestBodySize: config.HTTP_MAX_REQUEST_BODY_SIZE,
  globalMiddlewares: [loggingMiddleware()],
  openapi: {
    title: "Finansiap API",
    version: "1.0.0",
    description: "Multi-user finance tracker with local receipt inference",
    securitySchemes: {
      bearerAuth: SecuritySchemes.bearerAuth(),
    },
    servers: [
      {
        url: `http://localhost:${config.PORT}`,
        description: "Development server",
      },
      {
        url: `http://0.0.0.0:${config.PORT}`,
        description: "Development server",
      },
      {
        url: `http://127.0.0.1:${config.PORT}`,
        description: "Development server",
      },
      {
        url: config.APP_URL,
        description: "Production server",
      },
    ],
  },
  cors: {
    origin: (origin) => {
      const allowedOrigins = config.CORS_ORIGIN.split(",").map((o) => o.trim())
      return allowedOrigins.includes(origin)
    },
    credentials: true,
  },
})
