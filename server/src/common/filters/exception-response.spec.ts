import {
    ArgumentsHost,
    BadRequestException,
    HttpException,
    HttpStatus,
    UnauthorizedException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { MyLoggerService } from '../../my-logger/my-logger.service';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { createExceptionResponse } from './exception-response';
import { getExceptionMessage, getExceptionStack, isHttpException } from './exception-utils';

describe('HTTP exception response', () => {
    it('preserves explicit validation message arrays and status', () => {
        expect(
            createExceptionResponse(
                new BadRequestException(['invalid field', 'missing value']),
                true,
            ),
        ).toEqual({
            statusCode: 400,
            message: ['invalid field', 'missing value'],
            error: 'Bad Request',
        });
    });

    it('preserves an explicit unauthorized status and message', () => {
        const response = createExceptionResponse(
            new UnauthorizedException('Authentication required'),
            true,
        );
        expect(response.statusCode).toBe(401);
        expect(response.message).toBe('Authentication required');
    });

    it('handles a string-valued HTTP exception', () => {
        expect(
            createExceptionResponse(
                new HttpException('Service unavailable', HttpStatus.SERVICE_UNAVAILABLE),
                false,
            ),
        ).toEqual({ statusCode: 503, message: 'Service unavailable' });
    });

    it('redacts unexpected internal errors in production', () => {
        expect(createExceptionResponse(new Error('private-db-connection-string'), true)).toEqual({
            statusCode: 500,
            message: 'Something went wrong. Please try again later.',
        });
        expect(createExceptionResponse('internal detail', true).message).not.toContain(
            'internal detail',
        );
    });

    it('keeps local diagnostics and handles non-Error thrown values', () => {
        expect(createExceptionResponse(new Error('local detail'), false).message).toBe(
            'local detail',
        );
        expect(createExceptionResponse('local string', false).message).toBe('local string');
        expect(createExceptionResponse({ unknown: true }, false).message).toBe(
            'Internal server error',
        );
    });

    it('classifies errors and extracts only existing exception stacks', () => {
        const error = new BadRequestException('invalid');
        expect(isHttpException(error)).toBe(true);
        expect(isHttpException(new Error('x'))).toBe(false);
        expect(getExceptionMessage(error)).toBe('invalid');
        expect(getExceptionMessage('text')).toBe('text');
        expect(getExceptionMessage(null)).toBe('Unknown error');
        expect(getExceptionStack(error)).toContain('invalid');
        expect(getExceptionStack('text')).toBeUndefined();
    });
});

describe('HTTP exception filter diagnostics', () => {
    function runFilter(nodeEnv: 'production' | 'development') {
        const env = jest.replaceProperty(process, 'env', { NODE_ENV: nodeEnv });
        try {
            const getRequestUrl = jest.fn(() => '/example?fixture=local');
            const reply = jest.fn();
            const error = jest.fn();
            const setContext = jest.fn();
            const filter = new AllExceptionsFilter(
                { httpAdapter: { getRequestUrl, reply } } as unknown as HttpAdapterHost,
                { error, setContext } as unknown as MyLoggerService,
            );
            const response = {};
            const host = {
                switchToHttp: () => ({
                    getRequest: () => ({ method: 'GET' }),
                    getResponse: () => response,
                }),
            } as unknown as ArgumentsHost;
            const exception = new Error('synthetic diagnostic');
            filter.catch(exception, host);
            return { error, exception, getRequestUrl, reply, response };
        } finally {
            env.restore();
        }
    }

    it('uses only status and method for production logs while preserving the safe response', () => {
        const { error, getRequestUrl, reply, response } = runFilter('production');

        expect(getRequestUrl).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith('HTTP 500 GET');
        expect(reply).toHaveBeenCalledWith(
            response,
            { statusCode: 500, message: 'Something went wrong. Please try again later.' },
            500,
        );
    });

    it('keeps local request and exception diagnostics in development', () => {
        const { error, exception, getRequestUrl, reply, response } = runFilter('development');

        expect(getRequestUrl).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith('HTTP 500 GET /example?fixture=local', exception.stack);
        expect(reply).toHaveBeenCalledWith(
            response,
            expect.objectContaining({
                statusCode: 500,
                message: 'synthetic diagnostic',
                path: '/example?fixture=local',
                timestamp: expect.any(String),
            }),
            500,
        );
    });
});
