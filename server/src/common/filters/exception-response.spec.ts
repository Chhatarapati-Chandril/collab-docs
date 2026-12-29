import {
    BadRequestException,
    HttpException,
    HttpStatus,
    UnauthorizedException,
} from '@nestjs/common';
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
