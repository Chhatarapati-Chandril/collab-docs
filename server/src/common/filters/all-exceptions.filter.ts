import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Request, Response } from 'express';

import { MyLoggerService } from '../../my-logger/my-logger.service';

import { createExceptionResponse } from './exception-response';

import { getExceptionStack } from './exception-utils';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
    private readonly isProduction = process.env.NODE_ENV === 'production';

    constructor(
        private readonly httpAdapterHost: HttpAdapterHost,
        private readonly logger: MyLoggerService,
    ) {
        this.logger.setContext(AllExceptionsFilter.name);
    }

    catch(exception: unknown, host: ArgumentsHost): void {
        const { httpAdapter } = this.httpAdapterHost;

        const context = host.switchToHttp();

        const request = context.getRequest<Request>();

        const response = context.getResponse<Response>();

        const exceptionResponse = createExceptionResponse(exception, this.isProduction);
        const summary = `HTTP ${exceptionResponse.statusCode} ${request.method}`;

        if (this.isProduction) {
            // Avoid storing request URLs or raw exception diagnostics in production logs.
            this.logger.error(summary);
            httpAdapter.reply(
                response,
                this.createProductionResponse(exceptionResponse),
                exceptionResponse.statusCode,
            );
            return;
        }

        const path = String(httpAdapter.getRequestUrl(request));
        this.logger.error(`${summary} ${path}`, getExceptionStack(exception));
        httpAdapter.reply(
            response,
            this.createDevelopmentResponse(exceptionResponse, path),
            exceptionResponse.statusCode,
        );
    }

    private createProductionResponse(
        exceptionResponse: ReturnType<typeof createExceptionResponse>,
    ) {
        return {
            statusCode: exceptionResponse.statusCode,
            message: exceptionResponse.message,
        };
    }

    private createDevelopmentResponse(
        exceptionResponse: ReturnType<typeof createExceptionResponse>,
        path: string,
    ) {
        return {
            statusCode: exceptionResponse.statusCode,
            message: exceptionResponse.message,
            ...(exceptionResponse.error
                ? {
                      error: exceptionResponse.error,
                  }
                : {}),
            timestamp: new Date().toISOString(),
            path,
        };
    }
}
