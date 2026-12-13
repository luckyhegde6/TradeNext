// app/api/openapi/route.ts
import { NextResponse } from 'next/server';

const nse = (summary: string) => ({
    get: {
        summary,
        tags: ["NSE Analytics"],
        responses: {
            200: { description: "Success" },
            500: { description: "NSE fetch failure" },
        },
    },
});

const securityBearer = [{ bearerAuth: [] }];
const securityAdmin = [{ bearerAuth: [] }];

const openapi = {
    openapi: '3.0.3',
    info: {
        title: 'TradeNext API',
        version: '1.14.0',
        description: `## TradeNext Market Intelligence Platform API

### Quick Links
- [MCP API](/api/mcp) - Unified NSE data queries (26 functions)
- [API Documentation](/api/openapi) - This OpenAPI spec

### For AI Agents
This API is designed for programmatic access. Key endpoints:
- **MCP API** (/api/mcp): Use for all NSE data - unified interface
- **Stock Quotes**: /api/nse/stock/{symbol}/quote
- **Market Indices**: /api/nse/indexes
- **Corporate Actions**: /api/corporate-actions/combined
- **Analytics**: /api/nse/gainers, /api/nse/losers, /api/nse/most-active, /api/nse/volume-gainers, /api/nse/price-band-hitters, /api/nse/52-week-high

### Authentication
- Session-based auth via NextAuth (cookies)
- MCP API: Optional x-api-key header (set MCP_API_KEY to enable)

### Test Credentials
- Demo: demo@tradenext6.app / [password]
- Admin: admin@tradenext6.app / [password]`,
        contact: {
            name: 'TradeNext Support',
            email: 'support@tradenext.in'
        },
        license: {
            name: 'MIT',
            url: 'https://opensource.org/licenses/MIT'
        }
    },
    servers: [
        {
            url: 'https://tradenext6.netlify.app',
            description: 'Production server'
        },
        {
            url: 'http://localhost:3000',
            description: 'Development server'
        }
    ],
    security: [
        {
            bearerAuth: []
        }
    ],
    components: {
        securitySchemes: {
            bearerAuth: {
                type: 'http',
                scheme: 'bearer',
                bearerFormat: 'JWT'
            },
            apiKeyHeader: {
                type: 'apiKey',
                in: 'header',
                name: 'x-api-key',
                description: 'Optional API key for MCP endpoints. Set MCP_API_KEY env var to enable.'
            }
        },
        schemas: {
            User: {
                type: 'object',
                properties: {
                    id: { type: 'integer', example: 1 },
                    name: { type: 'string', nullable: true, example: 'John Doe' },
                    email: { type: 'string', format: 'email', example: 'john@example.com' },
                    role: { type: 'string', example: 'user' },
                    createdAt: { type: 'string', format: 'date-time' }
                }
            },
            StockQuote: {
                type: 'object',
                properties: {
                    symbol: { type: 'string', example: 'SBIN' },
                    companyName: { type: 'string', example: 'State Bank of India' },
                    identifier: { type: 'string', example: 'SBINEQN' },
                    lastPrice: { type: 'number', example: 520.50 },
                    open: { type: 'number', example: 515.00 },
                    dayHigh: { type: 'number', example: 525.00 },
                    dayLow: { type: 'number', example: 510.00 },
                    previousClose: { type: 'number', example: 518.00 },
                    change: { type: 'number', example: 2.50 },
                    pChange: { type: 'number', example: 0.48 },
                    totalTradedVolume: { type: 'integer', example: 1500000 },
                    yearHigh: { type: 'number', example: 600.00 },
                    yearLow: { type: 'number', example: 450.00 },
                    peRatio: { type: 'number', example: 15.2 },
                    marketCap: { type: 'number', example: 4500000000000 }
                }
            },
            IndexQuote: {
                type: 'object',
                properties: {
                    indexName: { type: 'string', example: 'NIFTY 50' },
                    lastPrice: { type: 'string', example: '19500.50' },
                    change: { type: 'string', example: '125.30' },
                    pChange: { type: 'string', example: '0.65' },
                    open: { type: 'string', example: '19400.00' },
                    high: { type: 'string', example: '19550.00' },
                    low: { type: 'string', example: '19350.00' },
                    previousClose: { type: 'string', example: '19375.20' },
                    yearHigh: { type: 'string', example: '20000.00' },
                    yearLow: { type: 'string', example: '15000.00' },
                    marketStatus: { type: 'string', example: 'Open' },
                    advances: { type: 'integer', example: 35 },
                    declines: { type: 'integer', example: 15 }
                }
            },
            Portfolio: {
                type: 'object',
                properties: {
                    id: { type: 'integer', example: 1 },
                    userId: { type: 'integer', example: 1 },
                    name: { type: 'string', example: 'My Portfolio' },
                    hasHoldings: { type: 'boolean', example: true },
                    totalValue: { type: 'number', example: 150000 },
                    totalInvested: { type: 'number', example: 100000 },
                    totalPnL: { type: 'number', example: 50000 },
                    totalPnLPercent: { type: 'number', example: 50.0 }
                }
            },
            Transaction: {
                type: 'object',
                properties: {
                    id: { type: 'integer', example: 1 },
                    ticker: { type: 'string', example: 'RELIANCE' },
                    side: { type: 'string', enum: ['BUY', 'SELL'], example: 'BUY' },
                    quantity: { type: 'integer', example: 100 },
                    price: { type: 'number', example: 2500.00 },
                    tradeDate: { type: 'string', format: 'date', example: '2024-01-15' },
                    fees: { type: 'number', nullable: true, example: 50.00 },
                    notes: { type: 'string', nullable: true, example: 'Initial purchase' }
                }
            },
            Alert: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'uuid' },
                    type: { type: 'string', example: 'price_above' },
                    symbol: { type: 'string', example: 'RELIANCE' },
                    condition: { type: 'object', properties: { threshold: { type: 'number', example: 2500 } } },
                    triggered: { type: 'boolean', example: false },
                    seen: { type: 'boolean', example: false },
                    createdAt: { type: 'string', format: 'date-time' }
                }
            },
            Notification: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'uuid' },
                    type: { type: 'string', example: 'alert_triggered' },
                    title: { type: 'string', example: 'Price Alert' },
                    message: { type: 'string', example: 'RELIANCE crossed above 2500' },
                    isRead: { type: 'boolean', example: false },
                    isAddressed: { type: 'boolean', example: false },
                    createdAt: { type: 'string', format: 'date-time' }
                }
            },
            Recommendation: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'uuid' },
                    symbol: { type: 'string', example: 'RELIANCE' },
                    recommendation: { type: 'string', enum: ['BUY', 'SELL', 'HOLD', 'ACCUMULATE', 'NEUTRAL'], example: 'BUY' },
                    targetPrice: { type: 'number', example: 2800 },
                    profitRangeMin: { type: 'number', example: 2600 },
                    profitRangeMax: { type: 'number', example: 3000 },
                    analystRating: { type: 'string', example: 'Strong Buy' },
                    isActive: { type: 'boolean', example: true },
                    createdAt: { type: 'string', format: 'date-time' }
                }
            },
            Watchlist: {
                type: 'object',
                properties: {
                    id: { type: 'integer', example: 1 },
                    name: { type: 'string', example: 'My Watchlist' },
                    symbols: { type: 'array', items: { type: 'string' }, example: ['RELIANCE', 'TCS', 'INFY'] },
                    createdAt: { type: 'string', format: 'date-time' }
                }
            },
            PaginatedResponse: {
                type: 'object',
                properties: {
                    items: { type: 'array', items: { type: 'object' } },
                    pagination: {
                        type: 'object',
                        properties: {
                            page: { type: 'integer', example: 1 },
                            limit: { type: 'integer', example: 20 },
                            total: { type: 'integer', example: 150 },
                            totalPages: { type: 'integer', example: 8 }
                        }
                    }
                }
            },
            Error: {
                type: 'object',
                properties: {
                    error: { type: 'string', example: 'Validation failed' },
                    details: { type: 'array', items: { type: 'string' } }
                }
            },
            McpResponse: {
                type: 'object',
                description: 'Standard MCP API response format',
                properties: {
                    success: { type: 'boolean', example: true },
                    function: { type: 'string', example: 'getStockQuote' },
                    data: { type: 'object', description: 'Response data from NSE API' },
                    timestamp: { type: 'string', format: 'date-time', example: '2026-03-27T12:00:00.000Z' }
                }
            },
            McpError: {
                type: 'object',
                description: 'MCP API error response',
                properties: {
                    error: { type: 'string', example: 'Bad Request' },
                    message: { type: 'string', example: 'Missing required parameter: symbol' },
                    function: { type: 'string', example: 'getStockQuote' }
                }
            },
            VolumeGainer: {
                type: 'object',
                properties: {
                    symbol: { type: 'string', example: 'SBIN' },
                    companyName: { type: 'string', example: 'State Bank of India' },
                    volume: { type: 'string', example: '221.74 L' },
                    week1AvgVolume: { type: 'number' },
                    week1volChange: { type: 'number' },
                    week2AvgVolume: { type: 'number' },
                    week2volChange: { type: 'number' },
                    ltp: { type: 'number', example: 520.5 },
                    pChange: { type: 'number', example: 1.2 },
                    turnover: { type: 'string', example: '1,753.99 Cr' }
                }
            },
            PriceBandHitter: {
                type: 'object',
                properties: {
                    symbol: { type: 'string', example: 'SBIN' },
                    series: { type: 'string', example: 'EQ' },
                    nearWKH: { type: 'number' },
                    nearWKL: { type: 'number' },
                    ltp: { type: 'number' },
                    change: { type: 'number' },
                    pChange: { type: 'number' },
                    priceBand: { type: 'string', example: '20' },
                    highPrice: { type: 'number' },
                    lowPrice: { type: 'number' },
                    yearHigh: { type: 'number' },
                    yearLow: { type: 'number' },
                    totalTradedVol: { type: 'string' },
                    turnover: { type: 'string' },
                    totalTradedVolcsv: { type: 'number' },
                    turnovercsv: { type: 'number' }
                }
            },
            Week52HighStock: {
                type: 'object',
                properties: {
                    symbol: { type: 'string', example: 'SBIN' },
                    companyName: { type: 'string', example: 'State Bank of India' },
                    series: { type: 'string', example: 'EQ' },
                    ltp: { type: 'number' },
                    change: { type: 'number' },
                    pChange: { type: 'number' },
                    nearWKH: { type: 'number' },
                    nearWKL: { type: 'number' },
                    new52WHL: { type: 'number' },
                    prev52WHL: { type: 'number' },
                    prevClose: { type: 'number', nullable: true },
                    prevHLDate: { type: 'string', nullable: true, example: '10-Dec-2026' }
                }
            }
        }
    },
    paths: {
        // ==================== AUTHENTICATION ====================
        '/api/auth/signin': {
            get: {
                summary: 'Sign in page',
                description: 'NextAuth sign-in page',
                tags: ['Authentication'],
                responses: { '200': { description: 'Sign-in form' } }
            }
        },
        '/api/auth/signout': {
            post: {
                summary: 'Sign out',
                description: 'Sign out the current user',
                tags: ['Authentication'],
                security: securityBearer,
                responses: {
                    '302': { description: 'Redirect to home' },
                    '401': { description: 'Unauthorized' }
                }
            }
        },

        // ==================== USER MANAGEMENT ====================
        '/api/users': {
            get: {
                summary: 'Get users (paginated)',
                tags: ['Users'],
                parameters: [
                    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
                    { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
                ],
                responses: {
                    '200': { description: 'Users list' },
                    '401': { description: 'Unauthorized' }
                }
            },
            post: {
                summary: 'Register new user',
                tags: ['Users'],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    email: { type: 'string', format: 'email' },
                                    password: { type: 'string', minLength: 6 }
                                },
                                required: ['email', 'password']
                            }
                        }
                    }
                },
                responses: {
                    '201': { description: 'User created' },
                    '400': { description: 'Invalid input' }
                }
            }
        },
        '/api/users/profile': {
            get: {
                summary: 'Get current user profile',
                tags: ['Users'],
                security: securityBearer,
                responses: { '200': { description: 'User profile' } }
            },
            put: {
                summary: 'Update user profile',
                tags: ['Users'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    mobile: { type: 'string' }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Profile updated' } }
            }
        },
        '/api/users/signup': {
            post: {
                summary: 'User registration',
                tags: ['Users'],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    email: { type: 'string', format: 'email' },
                                    password: { type: 'string', minLength: 6 }
                                },
                                required: ['email', 'password']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'User registered' } }
            }
        },

        // ==================== PORTFOLIO ====================
        '/api/portfolio': {
            get: {
                summary: 'Get user portfolio',
                tags: ['Portfolio'],
                security: securityBearer,
                parameters: [
                    { name: 'userId', in: 'query', schema: { type: 'integer' }, description: 'Admin only' }
                ],
                responses: { '200': { description: 'Portfolio data' } }
            },
            post: {
                summary: 'Update portfolio holdings',
                tags: ['Portfolio'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    holdings: { type: 'array', items: { type: 'object' } }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Portfolio updated' } }
            }
        },
        '/api/portfolio/create': {
            post: {
                summary: 'Initialize user portfolio',
                tags: ['Portfolio'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    userId: { type: 'integer' }
                                },
                                required: ['name']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Portfolio created' } }
            }
        },
        '/api/portfolio/{id}': {
            get: {
                summary: 'Get portfolio by ID',
                tags: ['Portfolio'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'Portfolio data' } }
            },
            delete: {
                summary: 'Delete portfolio',
                tags: ['Portfolio'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'Portfolio deleted' } }
            }
        },
        '/api/portfolio/transactions': {
            get: {
                summary: 'Get portfolio transactions',
                tags: ['Portfolio'],
                security: securityBearer,
                responses: { '200': { description: 'Transactions list' } }
            },
            post: {
                summary: 'Add transaction',
                tags: ['Portfolio'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    ticker: { type: 'string' },
                                    side: { type: 'string', enum: ['BUY', 'SELL'] },
                                    quantity: { type: 'integer' },
                                    price: { type: 'number' },
                                    tradeDate: { type: 'string', format: 'date' },
                                    fees: { type: 'number' },
                                    notes: { type: 'string' }
                                },
                                required: ['ticker', 'side', 'quantity', 'price']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Transaction added' } }
            }
        },
        '/api/portfolio/funds': {
            get: {
                summary: 'Get fund transactions',
                tags: ['Portfolio'],
                security: securityBearer,
                responses: { '200': { description: 'Fund transactions' } }
            },
            post: {
                summary: 'Add fund transaction',
                tags: ['Portfolio'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    type: { type: 'string', enum: ['DEPOSIT', 'WITHDRAWAL'] },
                                    amount: { type: 'number' },
                                    date: { type: 'string', format: 'date' },
                                    notes: { type: 'string' }
                                },
                                required: ['type', 'amount']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Fund transaction added' } }
            }
        },
        '/api/portfolio/import': {
            post: {
                summary: 'Import transactions from CSV',
                tags: ['Portfolio'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    csvData: { type: 'string' }
                                },
                                required: ['csvData']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Transactions imported' } }
            }
        },

        // ==================== USER HOLDINGS (NEW) ====================
        '/api/user/holdings': {
            get: {
                summary: 'Get user transactions',
                tags: ['User Holdings'],
                security: securityBearer,
                responses: { '200': { description: 'Transactions list' } }
            },
            post: {
                summary: 'Add transaction',
                tags: ['User Holdings'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    ticker: { type: 'string' },
                                    side: { type: 'string', enum: ['BUY', 'SELL'] },
                                    quantity: { type: 'integer' },
                                    price: { type: 'number' },
                                    tradeDate: { type: 'string', format: 'date' },
                                    fees: { type: 'number' },
                                    notes: { type: 'string' }
                                },
                                required: ['ticker', 'side', 'quantity', 'price']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Transaction added' } }
            },
            delete: {
                summary: 'Delete transaction',
                tags: ['User Holdings'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Transaction deleted' } }
            }
        },

        // ==================== ALERTS ====================
        '/api/alerts': {
            get: {
                summary: 'Get user alerts',
                tags: ['Alerts'],
                security: securityBearer,
                responses: { '200': { description: 'Alerts list' } }
            },
            post: {
                summary: 'Create alert',
                tags: ['Alerts'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    type: { type: 'string', enum: ['price_above', 'price_below', 'volume_spike', 'price_jump'] },
                                    symbol: { type: 'string' },
                                    condition: { type: 'object' }
                                },
                                required: ['type', 'condition']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Alert created' } }
            },
            put: {
                summary: 'Update alert',
                tags: ['Alerts'],
                security: securityBearer,
                parameters: [
                    { name: 'action', in: 'query', schema: { type: 'string', enum: ['update', 'markSeen', 'delete'] } },
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    type: { type: 'string' },
                                    symbol: { type: 'string' },
                                    condition: { type: 'object' }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Alert updated' } }
            },
            delete: {
                summary: 'Delete alert',
                tags: ['Alerts'],
                security: securityBearer,
                parameters: [
                    { name: 'action', in: 'query', schema: { type: 'string', enum: ['delete'] } },
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Alert deleted' } }
            }
        },
        '/api/user/alerts': {
            get: {
                summary: 'Get user alerts (new model)',
                tags: ['Alerts'],
                security: securityBearer,
                parameters: [
                    { name: 'status', in: 'query', schema: { type: 'string' } },
                    { name: 'today', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Alerts list' } }
            },
            post: {
                summary: 'Create alert',
                tags: ['Alerts'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    symbol: { type: 'string' },
                                    alertType: { type: 'string', enum: ['price_above', 'price_below', 'volume_spike', 'custom'] },
                                    title: { type: 'string' },
                                    message: { type: 'string' },
                                    targetPrice: { type: 'number' }
                                },
                                required: ['alertType', 'title']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Alert created' } }
            },
            put: {
                summary: 'Update alert',
                tags: ['Alerts'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    id: { type: 'string' },
                                    status: { type: 'string' },
                                    currentPrice: { type: 'number' }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Alert updated' } }
            },
            delete: {
                summary: 'Delete alert',
                tags: ['Alerts'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Alert deleted' } }
            }
        },

        // ==================== NOTIFICATIONS ====================
        '/api/notifications': {
            get: {
                summary: 'Get user notifications',
                tags: ['Notifications'],
                security: securityBearer,
                responses: { '200': { description: 'Notifications list' } }
            }
        },
        '/api/notifications/read-all': {
            post: {
                summary: 'Mark all notifications as read',
                tags: ['Notifications'],
                security: securityBearer,
                responses: { '200': { description: 'Notifications marked as read' } }
            }
        },
        '/api/user/notifications': {
            get: {
                summary: 'Get user notifications',
                tags: ['Notifications'],
                security: securityBearer,
                responses: { '200': { description: 'Notifications list' } }
            }
        },
        '/api/admin/notifications': {
            get: {
                summary: 'Get admin notifications',
                tags: ['Admin - Notifications'],
                security: securityAdmin,
                parameters: [
                    { name: 'addressed', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Notifications list' } }
            },
            put: {
                summary: 'Update notification (mark read/address)',
                tags: ['Admin - Notifications'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    id: { type: 'string' },
                                    action: { type: 'string', enum: ['markRead', 'address', 'markAllRead'] },
                                    response: { type: 'string' }
                                },
                                required: ['id', 'action']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Notification updated' } }
            },
            delete: {
                summary: 'Delete notification',
                tags: ['Admin - Notifications'],
                security: securityAdmin,
                parameters: [
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Notification deleted' } }
            }
        },

        // ==================== WATCHLIST ====================
        '/api/user/watchlist': {
            get: {
                summary: 'Get user watchlists',
                tags: ['Watchlist'],
                security: securityBearer,
                responses: { '200': { description: 'Watchlists' } }
            },
            post: {
                summary: 'Create watchlist',
                tags: ['Watchlist'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    symbols: { type: 'array', items: { type: 'string' } }
                                },
                                required: ['name']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Watchlist created' } }
            }
        },
        '/api/user/watchlist/{id}': {
            get: {
                summary: 'Get watchlist by ID',
                tags: ['Watchlist'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'Watchlist data' } }
            },
            put: {
                summary: 'Update watchlist',
                tags: ['Watchlist'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    symbols: { type: 'array', items: { type: 'string' } }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Watchlist updated' } }
            },
            delete: {
                summary: 'Delete watchlist',
                tags: ['Watchlist'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'Watchlist deleted' } }
            }
        },

        // ==================== RECOMMENDATIONS ====================
        '/api/user/recommendations': {
            get: {
                summary: 'Get user recommendations',
                tags: ['Recommendations'],
                security: securityBearer,
                responses: { '200': { description: 'Recommendations list' } }
            },
            post: {
                summary: 'Subscribe to recommendation',
                tags: ['Recommendations'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    recommendationId: { type: 'string' }
                                },
                                required: ['recommendationId']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Subscribed' } }
            },
            delete: {
                summary: 'Unsubscribe from recommendation',
                tags: ['Recommendations'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'query', schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Unsubscribed' } }
            }
        },
        '/api/user/subscriptions': {
            get: {
                summary: 'Get user subscriptions',
                tags: ['Recommendations'],
                security: securityBearer,
                responses: { '200': { description: 'Subscriptions list' } }
            }
        },

        // ==================== MARKET DATA ====================
        '/api/nse/stock/{symbol}/quote': {
            get: {
                summary: 'Get stock quote',
                tags: ['Market Data'],
                parameters: [
                    { name: 'symbol', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Stock quote' } }
            }
        },
        '/api/nse/stock/{symbol}/chart': {
            get: {
                summary: 'Get stock chart data',
                tags: ['Market Data'],
                parameters: [
                    { name: 'symbol', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'days', in: 'query', schema: { type: 'string', enum: ['1D', '1W', '1M', '3M', '6M', '1Y'], default: '1D' } }
                ],
                responses: { '200': { description: 'Chart data' } }
            }
        },
        '/api/nse/stock/{symbol}/corporate': {
            get: {
                summary: 'Get stock corporate data',
                tags: ['Market Data'],
                parameters: [
                    { name: 'symbol', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'type', in: 'query', schema: { type: 'string', enum: ['all', 'financials', 'events', 'announcements', 'actions'], default: 'all' } }
                ],
                responses: { '200': { description: 'Corporate data' } }
            }
        },
        '/api/nse/stock/{symbol}/trends': {
            get: {
                summary: 'Get stock trends',
                tags: ['Market Data'],
                parameters: [
                    { name: 'symbol', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Trends data' } }
            }
        },
        '/api/nse/index/{index}/quote': nse('Get index quote'),
        '/api/nse/indexes': nse('Get all indices'),
        '/api/nse/index/{index}/chart': nse('Get index chart'),
        '/api/nse/index/{index}/heatmap': nse('Get index constituents heatmap'),
        '/api/nse/index/{index}/symbols': nse('Get index constituents'),
        '/api/nse/index/{index}/announcements': nse('Get index announcements'),
        '/api/nse/index/{index}/corp-actions': nse('Get index corporate actions'),
        '/api/nse/index/{index}/advance-decline': nse('Get index advance/decline'),
        '/api/nse/advance-decline': nse('Get advance/decline analysis'),
         '/api/nse/corporate-announcements': nse('Get corporate announcements'),
         '/api/nse/corporate-events': nse('Get corporate events'),
         '/api/nse/corporate-info': nse('Get corporate info'),
        '/api/nse/corporate-news': nse('Get corporate news'),
        '/api/nse/insider-trading': nse('Get insider trading'),
        '/api/nse/deals': nse('Get deals'),
        '/api/nse/gainers': nse('Get gainers'),
        '/api/nse/losers': nse('Get losers'),
        '/api/nse/most-active': nse('Get most active'),
        '/api/nse/marquee': nse('Get marquee data'),
        '/api/nse/volume-gainers': {
            get: {
                summary: 'Get volume gainers',
                tags: ['NSE Analytics'],
                responses: {
                    200: {
                        description: 'Volume gainers',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        data: { type: 'array', items: { $ref: '#/components/schemas/VolumeGainer' } },
                                        stale: { type: 'boolean' }
                                    }
                                }
                            }
                        }
                    },
                    500: { description: 'NSE fetch failure' }
                }
            }
        },
        '/api/nse/price-band-hitters': {
            get: {
                summary: 'Get price band hitters',
                tags: ['NSE Analytics'],
                responses: {
                    200: {
                        description: 'Price band hitters',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        upper: { type: 'array', items: { $ref: '#/components/schemas/PriceBandHitter' } },
                                        lower: { type: 'array', items: { $ref: '#/components/schemas/PriceBandHitter' } },
                                        both: { type: 'array', items: { $ref: '#/components/schemas/PriceBandHitter' } },
                                        data: { type: 'array', items: { $ref: '#/components/schemas/PriceBandHitter' } },
                                        count: {
                                            type: 'object',
                                            properties: {
                                                TOTAL: { type: 'integer' },
                                                UPPER: { type: 'integer' },
                                                LOWER: { type: 'integer' },
                                                BOTH: { type: 'integer' }
                                            }
                                        },
                                        stale: { type: 'boolean' }
                                    }
                                }
                            }
                        }
                    },
                    500: { description: 'NSE fetch failure' }
                }
            }
        },
        '/api/nse/52-week-high': {
            get: {
                summary: 'Get 52-week high stocks',
                tags: ['NSE Analytics'],
                responses: {
                    200: {
                        description: '52-week high stocks',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        high: { type: 'integer' },
                                        low: { type: 'integer' },
                                        data: { type: 'array', items: { $ref: '#/components/schemas/Week52HighStock' } },
                                        timestamp: { type: 'string', example: '11-Dec-2026 16:00:00' },
                                        stale: { type: 'boolean' }
                                    }
                                }
                            }
                        }
                    },
                    500: { description: 'NSE fetch failure' }
                }
            }
        },

        // ==================== COMPANY DATA ====================
        '/api/company/{ticker}': {
            get: {
                summary: 'Get company fundamentals and price data',
                tags: ['Company'],
                parameters: [
                    { name: 'ticker', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Company data' } }
            }
        },
        '/api/company/{ticker}/fscore': {
            get: {
                summary: 'Get Piotroski F-Score',
                tags: ['Company'],
                parameters: [
                    { name: 'ticker', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'F-Score data' } }
            }
        },

        // ==================== ANALYTICS ====================
        '/api/analytics/market': {
            get: {
                summary: 'Get market analytics',
                tags: ['Analytics'],
                responses: { '200': { description: 'Market analytics' } }
            }
        },
        '/api/analytics/stock/{ticker}': {
            get: {
                summary: 'Get stock analytics',
                tags: ['Analytics'],
                parameters: [
                    { name: 'ticker', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Stock analytics' } }
            }
        },
        '/api/analytics/portfolio/{id}': {
            get: {
                summary: 'Get portfolio analytics',
                tags: ['Analytics'],
                security: securityBearer,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'Portfolio analytics' } }
            }
        },

        // ==================== SCREENER ====================
        '/api/screener': {
            get: {
                summary: 'Get stock screener',
                tags: ['Screener'],
                responses: { '200': { description: 'Screener results' } }
            }
        },
        '/api/screener/saved': {
            get: {
                summary: 'Get saved screeners',
                tags: ['Screener'],
                security: securityBearer,
                responses: { '200': { description: 'Saved screeners' } }
            },
            post: {
                summary: 'Save screener',
                tags: ['Screener'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    filters: { type: 'object' }
                                },
                                required: ['name', 'filters']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Screener saved' } }
            }
        },

        // ==================== NEWS ====================
        '/api/news/market': {
            get: {
                summary: 'Get market news',
                tags: ['News'],
                parameters: [
                    { name: 'type', in: 'query', schema: { type: 'string', enum: ['all', 'india', 'global'], default: 'all' } },
                    { name: 'force', in: 'query', schema: { type: 'boolean', default: false } }
                ],
                responses: { '200': { description: 'Market news' } }
            }
        },
        '/api/announcements': {
            get: {
                summary: 'Get corporate announcements',
                tags: ['Announcements'],
                parameters: [
                    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
                    { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
                ],
                responses: { '200': { description: 'Announcements' } }
            }
        },

        // ==================== COMPARISON ====================
        '/api/compare': {
            get: {
                summary: 'Compare stocks',
                tags: ['Comparison'],
                parameters: [
                    { name: 'symbols', in: 'query', schema: { type: 'string' }, description: 'Comma-separated symbols' }
                ],
                responses: { '200': { description: 'Comparison data' } }
            }
        },

        // ==================== QUOTE ====================
        '/api/quote': {
            get: {
                summary: 'Get quotes for multiple symbols',
                tags: ['Quote'],
                parameters: [
                    { name: 'symbols', in: 'query', schema: { type: 'string' }, description: 'Comma-separated symbols' }
                ],
                responses: { '200': { description: 'Quotes' } }
            }
        },

        // ==================== SYMBOLS ====================
        '/api/symbols/search': {
            get: {
                summary: 'Search symbols',
                tags: ['Symbols'],
                parameters: [
                    { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search query' }
                ],
                responses: { '200': { description: 'Search results' } }
            }
        },

        // ==================== POSTS ====================
        '/api/posts': {
            get: {
                summary: 'Get posts',
                tags: ['Posts'],
                parameters: [
                    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } }
                ],
                responses: { '200': { description: 'Posts list' } }
            },
            post: {
                summary: 'Create post',
                tags: ['Posts'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    title: { type: 'string' },
                                    content: { type: 'string' }
                                },
                                required: ['title']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Post created' } }
            }
        },
        '/api/home/recent-posts': {
            get: {
                summary: 'Get recent posts for home page',
                tags: ['Posts'],
                responses: { '200': { description: 'Recent posts' } }
            }
        },

        // ==================== CACHE ====================
        '/api/cache': {
            get: {
                summary: 'Get cache statistics',
                tags: ['System'],
                parameters: [
                    { name: 'action', in: 'query', schema: { type: 'string', enum: ['metrics', 'cleanup', 'clear-hot', 'clear-static', 'clear-all'] } }
                ],
                responses: { '200': { description: 'Cache stats' } }
            },
            post: {
                summary: 'Perform cache operations',
                tags: ['System'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    action: { type: 'string', enum: ['cleanup', 'clear', 'clear-hot', 'clear-static'] }
                                },
                                required: ['action']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Operation completed' } }
            }
        },

        // ==================== JOBS ====================
        '/api/jobs/{jobId}': {
            get: {
                summary: 'Get background job status',
                tags: ['Jobs'],
                parameters: [
                    { name: 'jobId', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: { '200': { description: 'Job status' }, '404': { description: 'Job not found' } }
            }
        },

        // ==================== INGESTION ====================
        '/api/ingest/run': {
            post: {
                summary: 'Trigger CSV data ingestion',
                tags: ['Admin - Ingestion'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    csvPath: { type: 'string' },
                                    sync: { type: 'boolean', default: false }
                                }
                            }
                        }
                    }
                },
                responses: {
                    '200': { description: 'Completed' },
                    '202': { description: 'Queued' }
                }
            }
        },
        '/api/ingest/from-zip': {
            post: {
                summary: 'Ingest data from ZIP file',
                tags: ['Admin - Ingestion'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    url: { type: 'string' }
                                },
                                required: ['url']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Ingestion started' } }
            }
        },

        // ==================== ADMIN - WORKERS ====================
        '/api/admin/workers/execute': {
            get: {
                summary: 'Atomically claim next pending task (admin; standalone external-worker API)',
                tags: ['Admin - Workers'],
                security: securityAdmin,
                parameters: [
                    { name: 'workerId', in: 'query', required: true, schema: { type: 'string' } }
                ],
                responses: {
                    '200': { description: 'task=... claimed (atomic updateMany pending->running) OR task=null (no pending / lost race / already claimed); does NOT execute; completion via PUT' },
                    '400': { description: 'Missing workerId' },
                    '401': { description: 'Unauthorized (admin session required — previously no auth)' }
                }
            },
            put: {
                summary: 'Report task completion/failure (admin; standalone external-worker API)',
                tags: ['Admin - Workers'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { type: 'object', properties: { taskId: { type: 'string' }, status: { type: 'string', enum: ['completed', 'failed'] }, result: {}, error: { type: 'string' } }, required: ['taskId', 'status'] } } }
                },
                responses: {
                    '200': { description: 'Updated; on failed + retryCount<maxRetries requeues pending + retryCount++' },
                    '400': { description: 'Validation error (status constrained to completed|failed)' },
                    '401': { description: 'Unauthorized (admin session required — previously no auth)' }
                }
            }
        },
        '/api/admin/workers/status': {
            get: {
                summary: 'List worker heartbeats (admin)',
                tags: ['Admin - Workers'],
                security: securityAdmin,
                parameters: [
                    { name: 'includeOffline', in: 'query', schema: { type: 'boolean', default: false } },
                    { name: 'limit', in: 'query', schema: { type: 'integer', default: 200, maximum: 1000 }, description: 'Cap on rows read (ordered by lastHeartbeat desc); SRE hardening against unbounded worker_status reads' }
                ],
                responses: { '200': { description: 'Worker status rows (workers without a heartbeat in the last 5 min are dropped unless includeOffline=true); falls back to the SQLite mirror during a DB outage' } }
            },
            post: {
                summary: 'Worker heartbeat upsert (admin)',
                tags: ['Admin - Workers'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    workerId: { type: 'string' },
                                    workerName: { type: 'string' },
                                    status: { type: 'string', enum: ['idle', 'busy', 'offline'] },
                                    currentTaskId: { type: 'string' },
                                    cpuUsage: { type: 'number' },
                                    memoryUsage: { type: 'number' }
                                },
                                required: ['workerId', 'status']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Upserted worker status' }, '401': { description: 'Unauthorized' } }
            }
        },

        // ==================== ADMIN - PREDEPLOY PRESERVE ====================
        // v3.40.3, spec 14 — predeploy mirror-preservation guard. Auth is dual:
        // the `x-deploy-guard-token` header OR an admin session. When
        // DEPLOY_GUARD_TOKEN is unset, token callers receive 503
        // guard_token_not_configured (never open access).
        '/api/admin/predeploy/preserve': {
            get: {
                summary: 'Predeploy guard status (admin): pending outbox, plan-limit breaker, versioned backups',
                tags: ['Admin - Deploy'],
                security: securityAdmin,
                parameters: [
                    { name: 'x-deploy-guard-token', in: 'header', required: false, schema: { type: 'string', description: 'Shared secret set in DEPLOY_GUARD_TOKEN (builds+runtime scope)' } }
                ],
                responses: {
                    '200': { description: '{ success, breakerOpen, sqliteReady, pending, backups, keep }' },
                    '401': { description: 'Unauthorized' },
                    '503': { description: 'guard_token_not_configured' }
                }
            },
            post: {
                summary: 'Preserve mirror pre-deploy (admin): snapshot → versioned Blobs backup → SQLite→Prisma push (when the breaker is closed)',
                tags: ['Admin - Deploy'],
                security: securityAdmin,
                parameters: [
                    { name: 'x-deploy-guard-token', in: 'header', required: false, schema: { type: 'string', description: 'Shared secret set in DEPLOY_GUARD_TOKEN (builds+runtime scope)' } }
                ],
                responses: {
                    '200': { description: '{ success, mode: pushed|backed_up|skipped, pendingBefore, snapshotBytes, backupKey, pruned, pushed, synced, failed, breakerOpen, message }' },
                    '401': { description: 'Unauthorized' },
                    '500': { description: '{ success: false, error: "push_failed", detail, mode, snapshotBytes, backupKey, pendingBefore }' },
                    '503': { description: 'guard_token_not_configured' }
                }
            }
        },

        // ==================== ADMIN - USERS ====================
        '/api/admin/users': {
            get: {
                summary: 'Get all users (admin)',
                tags: ['Admin - Users'],
                security: securityAdmin,
                parameters: [
                    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
                    { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
                ],
                responses: { '200': { description: 'Users list' } }
            }
        },
        '/api/admin/users/{id}': {
            get: {
                summary: 'Get user by ID (admin)',
                tags: ['Admin - Users'],
                security: securityAdmin,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'User data' } }
            },
            put: {
                summary: 'Update user (admin)',
                tags: ['Admin - Users'],
                security: securityAdmin,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' },
                                    role: { type: 'string', enum: ['user', 'admin'] },
                                    email: { type: 'string' }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'User updated' } }
            },
            delete: {
                summary: 'Delete user (admin)',
                tags: ['Admin - Users'],
                security: securityAdmin,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'User deleted' } }
            }
        },
        '/api/admin/users/{id}/portfolio': {
            get: {
                summary: 'Get user portfolio (admin)',
                tags: ['Admin - Users'],
                security: securityAdmin,
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
                ],
                responses: { '200': { description: 'User portfolio' } }
            }
        },
        '/api/admin/active-users': {
            get: {
                summary: 'Get active users statistics',
                tags: ['Admin - Users'],
                security: securityAdmin,
                responses: { '200': { description: 'Active users data' } }
            }
        },

        // ==================== ADMIN - STATS ====================
        '/api/admin/stats': {
            get: {
                summary: 'Get admin statistics',
                tags: ['Admin - Stats'],
                security: securityAdmin,
                responses: { '200': { description: 'System stats' } }
            }
        },

        // ==================== ADMIN - ALERTS ====================
        '/api/admin/alerts': {
            get: {
                summary: 'Get all alerts (admin)',
                tags: ['Admin - Alerts'],
                security: securityAdmin,
                responses: { '200': { description: 'All alerts' } }
            }
        },

        // ==================== ADMIN - HOLDINGS ====================
        '/api/admin/holdings': {
            get: {
                summary: 'Get all user holdings (admin)',
                tags: ['Admin - Holdings'],
                security: securityAdmin,
                responses: { '200': { description: 'All holdings' } }
            },
            post: {
                summary: 'Add transaction for user (admin)',
                tags: ['Admin - Holdings'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    userId: { type: 'integer' },
                                    ticker: { type: 'string' },
                                    side: { type: 'string', enum: ['BUY', 'SELL'] },
                                    quantity: { type: 'integer' },
                                    price: { type: 'number' },
                                    tradeDate: { type: 'string', format: 'date' }
                                },
                                required: ['userId', 'ticker', 'side', 'quantity', 'price']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Transaction added' } }
            }
        },

        // ==================== ADMIN - RECOMMENDATIONS ====================
        '/api/admin/recommendations': {
            get: {
                summary: 'Get all recommendations (admin)',
                tags: ['Admin - Recommendations'],
                security: securityAdmin,
                responses: { '200': { description: 'All recommendations' } }
            },
            post: {
                summary: 'Create recommendation (admin)',
                tags: ['Admin - Recommendations'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    symbol: { type: 'string' },
                                    recommendation: { type: 'string', enum: ['BUY', 'SELL', 'HOLD', 'ACCUMULATE', 'NEUTRAL'] },
                                    entryRange: { type: 'string' },
                                    shortTerm: { type: 'string' },
                                    longTerm: { type: 'string' },
                                    intraday: { type: 'string' },
                                    targetPrice: { type: 'number' },
                                    profitRangeMin: { type: 'number' },
                                    profitRangeMax: { type: 'number' },
                                    analystRating: { type: 'string' },
                                    analysis: { type: 'string' },
                                    isActive: { type: 'boolean', default: true }
                                },
                                required: ['symbol', 'recommendation']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Recommendation created' } }
            }
        },

        // ==================== ADMIN - RECOMMENDATION ARCHIVE ====================
        '/api/admin/recommendations/archive': {
            post: {
                summary: 'Run manual recommendation archival sweep (age >= 360d -> RecommendationArchive)',
                tags: ['Admin - Recommendations'],
                security: securityAdmin,
                responses: { '200': { description: '{ success, archived, failed } counts' } }
            }
        },

        // ==================== PUBLIC - RECOMMENDATION PERFORMANCE ====================
        '/api/recommendations/performance': {
            get: {
                summary: 'Public paginated recommendation performance list (tracking/target_achieved/stop_loss_hit)',
                tags: ['Recommendations'],
                parameters: [
                    { name: 'limit', in: 'query', schema: { type: 'integer', default: 25, maximum: 200 } },
                    { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
                    { name: 'status', in: 'query', schema: { type: 'string', enum: ['tracking', 'target_achieved', 'stop_loss_hit'] } },
                    { name: 'category', in: 'query', schema: { type: 'string', enum: ['btst', 'short', 'swing', 'medium', 'long'] } },
                    { name: 'recommendation', in: 'query', schema: { type: 'string', enum: ['BUY', 'HOLD', 'SELL'] } },
                    { name: 'sort', in: 'query', schema: { type: 'string', enum: ['createdAt', 'returnPercent', 'symbol', 'confidence', 'entryPrice', 'currentPrice', 'targetPrice', 'stopLoss', 'daysTracked', 'lastCheckedAt'] } },
                    { name: 'order', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
                    { name: 'columns', in: 'query', schema: { type: 'string', description: '1 = return dynamic column metadata' } }
                ],
                responses: { '200': { description: '{ success, items, total, columns, cachedAt }' } }
            }
        },

        // ==================== ADMIN - AUDIT ====================
        '/api/admin/audit': {
            get: {
                summary: 'Get audit logs (admin)',
                tags: ['Admin - Audit'],
                security: securityAdmin,
                parameters: [
                    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
                    { name: 'action', in: 'query', schema: { type: 'string' } },
                    { name: 'startDate', in: 'query', schema: { type: 'string', format: 'date' } },
                    { name: 'endDate', in: 'query', schema: { type: 'string', format: 'date' } }
                ],
                responses: { '200': { description: 'Audit logs' } }
            }
        },

        // ==================== ADMIN - SYMBOLS ====================
        '/api/admin/symbols': {
            get: {
                summary: 'Get all symbols (admin)',
                tags: ['Admin - Symbols'],
                security: securityAdmin,
                responses: { '200': { description: 'All symbols' } }
            },
            post: {
                summary: 'Add symbol (admin)',
                tags: ['Admin - Symbols'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    symbol: { type: 'string' },
                                    companyName: { type: 'string' },
                                    series: { type: 'string' },
                                    industry: { type: 'string' }
                                },
                                required: ['symbol', 'companyName']
                            }
                        }
                    }
                },
                responses: { '201': { description: 'Symbol created' } }
            }
        },

        // ==================== ADMIN - UPLOAD ====================
        '/api/admin/upload': {
            post: {
                summary: 'Upload file (admin)',
                tags: ['Admin - Upload'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'multipart/form-data': {
                            schema: {
                                type: 'object',
                                properties: {
                                    file: { type: 'string', format: 'binary' }
                                }
                            }
                        }
                    }
                },
                responses: { '200': { description: 'File uploaded' } }
            }
        },

        // ==================== ADMIN - NSE SYNC ====================
        '/api/admin/nse/sync': {
            post: {
                summary: 'Sync NSE data (admin)',
                tags: ['Admin - NSE'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    type: { type: 'string', enum: ['symbols', 'quotes', 'indices'] }
                                },
                                required: ['type']
                            }
                        }
                    }
                },
                responses: { '200': { description: 'Sync started' } }
            }
        },

        // ==================== ADMIN - INGEST ANNOUNCEMENTS ====================
        '/api/admin/ingest/announcements': {
            post: {
                summary: 'Ingest announcements (admin)',
                tags: ['Admin - Ingestion'],
                security: securityAdmin,
                responses: { '200': { description: 'Ingest started' } }
            }
        },

        // ==================== Backtest ====================
        '/api/backtest/run': {
            post: {
                summary: 'Run a backtest for a single symbol',
                description: 'Runs a backtest against historical OHLCV data. Data is fetched through the cache chain: memory (24h) → backtest_history temp table → daily_prices (read-only) → NSE live. NSE-fetched bars are NEVER written to main daily_prices. Response includes dataSource: "memory" | "db" | "daily_prices" | "nse".',
                tags: ['Backtest'],
                security: securityBearer,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    symbol: { type: 'string', description: 'Stock symbol (e.g., RELIANCE)' },
                                    entryFilter: { type: 'object', description: 'FilterGroup condition tree for entry' },
                                    exitFilter: { type: 'object', description: 'Optional FilterGroup condition tree for exit' },
                                    profitTarget: { type: 'number', description: 'Profit target %' },
                                    stopLoss: { type: 'number', description: 'Stop loss %' },
                                    trailingStop: { type: 'number', description: 'Trailing stop %' },
                                    maxHoldingBars: { type: 'number', description: 'Max holding period in bars' },
                                    initialCapital: { type: 'number', description: 'Starting capital (required, positive)' },
                                    positionSizePercent: { type: 'number', description: 'Position size as % of capital' },
                                    name: { type: 'string', description: 'Optional run name' }
                                },
                                required: ['symbol', 'entryFilter', 'initialCapital']
                            }
                        }
                    }
                },
                responses: {
                    '200': {
                        description: 'Backtest completed',
                        content: {
                            'application/json': {
                                example: {
                                    success: true,
                                    run: { id: 1, name: 'Backtest: RELIANCE', status: 'completed', totalTrades: 12 },
                                    metrics: { totalTrades: 12, winRate: 58.3, totalReturn: 24.5, maxDrawdownPercent: 8.2, sharpeRatio: 1.4 },
                                    trades: [],
                                    barCount: 1250,
                                    dataSource: 'nse'
                                }
                            }
                        }
                    },
                    '400': { description: 'Bad Request - missing/insufficient data' },
                    '401': { description: 'Unauthorized' },
                    '404': { description: 'Symbol not found' },
                    '500': { description: 'Internal Server Error' }
                }
            }
        },

        // ==================== MCP API (Machine Communication Protocol) ====================
        '/api/mcp': {
            post: {
                summary: 'Execute MCP function',
                description: 'Execute a Machine Communication Protocol function for NSE data. Provides unified interface for all NSE real-time data queries.',
                tags: ['MCP API'],
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    function: { 
                                        type: 'string', 
                                        description: 'MCP function name to execute',
                                        enum: [
                                            'listFunctions', 'describe', 'schema', 'help',
                                            'getIndexData', 'getMarketIndices', 'getStockQuote', 'getStockChart',
                                            'getHistoricalData',
                                            'getGainers', 'getLosers', 'getMostActive', 'getAdvanceDecline',
                                            'getCorporateActions', 'getCorporateInfo', 'getMarquee', 'getDeals',
                                            'getAnnouncements', 'getInsiderTrading', 'getEvents', 'getHeatmap',
                                            'getSymbols', 'getTrends', 'getCorpActions', 'getAnnouncementsByIndex',
                                            'getStockCorporate',
                                            'getIpoAnalysis', 'getIpoIssueDetail', 'getNseEvents',
                                            'getOptionChain', 'getFoExpiries'
                                        ]
                                    },
                                    parameters: { 
                                        type: 'object', 
                                        description: 'Function-specific parameters',
                                        properties: {
                                            symbol: { type: 'string', description: 'Stock symbol (e.g., RELIANCE, TCS)' },
                                            indexName: { type: 'string', description: 'Index name (e.g., NIFTY 50, NIFTY BANK)' },
                                            period: { type: 'string', description: 'Time period (1D, 1W, 1M, 3M, 6M, 1Y, 5Y)' },
                                            interval: { type: 'string', description: 'Data interval (1min, 5min, 15min, 30min, 1hour, 1day)' },
                                            mode: { type: 'string', description: 'Deals mode (block_deals, bulk_deals)' },
                                            functionName: { type: 'string', description: 'Function name for describe/schema' },
                                            minDividend: { type: 'number', description: 'Minimum dividend for filtering' },
                                            from: { type: 'string', description: 'Start date (YYYY-MM-DD) — for getHistoricalData' },
                                            to: { type: 'string', description: 'End date (YYYY-MM-DD) — for getHistoricalData' }
                                        }
                                    }
                                },
                                required: ['function']
                            },
                            example: {
                                function: 'getStockQuote',
                                parameters: { symbol: 'RELIANCE' }
                            }
                        }
                    }
                },
                security: [], // Optional - set MCP_API_KEY env var to enable
                responses: {
                    '200': { 
                        description: 'Success',
                        content: {
                            'application/json': {
                                example: {
                                    success: true,
                                    function: 'getStockQuote',
                                    data: { /* NSE response data */ },
                                    timestamp: '2026-03-27T12:00:00.000Z'
                                }
                            }
                        }
                    },
                    '400': { description: 'Bad Request - missing required parameters' },
                    '401': { description: 'Unauthorized - invalid API key' },
                    '500': { description: 'Internal Server Error' }
                }
            },
            get: {
                summary: 'Query MCP via GET',
                description: 'Access MCP functions via query parameters. Limited support - use POST for full functionality.',
                tags: ['MCP API'],
                parameters: [
                    { name: 'function', in: 'query', required: true, schema: { type: 'string' }, description: 'MCP function name' },
                    { name: 'symbol', in: 'query', schema: { type: 'string' }, description: 'Stock symbol' },
                    { name: 'indexName', in: 'query', schema: { type: 'string' }, description: 'Index name' }
                ],
                responses: {
                    '200': { description: 'Success' },
                    '400': { description: 'Bad Request' }
                }
            }
        },

        // MCP Function Details - Agent-friendly documentation
        '/api/mcp/listFunctions': {
            get: {
                summary: 'List all MCP functions',
                description: 'Returns list of all available MCP functions with descriptions. Use for API discovery.',
                tags: ['MCP API - Discovery'],
                responses: {
                    '200': {
                        description: 'List of available functions',
                        content: {
                            'application/json': {
                                example: [
                                    { name: 'getIndexData', description: 'Get all market indices' },
                                    { name: 'getStockQuote', description: 'Get real-time stock quote' },
                                    { name: 'getGainers', description: 'Get top gainers for index' }
                                ]
                            }
                        }
                    }
                }
            }
        },
        '/api/mcp/help': {
            get: {
                summary: 'Get MCP help',
                description: 'Returns comprehensive help information including usage examples and available functions.',
                tags: ['MCP API - Discovery'],
                responses: {
                    '200': {
                        description: 'Help information',
                        content: {
                            'application/json': {
                                example: {
                                    message: 'TradeNext MCP API',
                                    version: '1.0.0',
                                    usage: 'POST with { function, parameters } or GET ?function=name&...',
                                    functions: [
                                        { name: 'getStockQuote', description: 'Real-time stock quote' },
                                        { name: 'getIndexData', description: 'All market indices' }
                                    ]
                                }
                            }
                        }
                    }
                }
            }
        },
        '/api/fo/chain': {
            get: {
                summary: 'Get F&O option chain (NSE option-chain-v3)',
                description: 'Returns the option chain for a symbol (NIFTY/BANKNIFTY/FINNIFTY/SENSEX/BANKEX → Indices, else Stocks) with optional expiry filter. Includes CE/PE records (bid/ask, OI, volume, IV, Greeks, OI change) + top-level filtered totals (total OI/volume per side) + strike prices + expiry dates.',
                tags: ['F&O'],
                parameters: [
                    { name: 'symbol', in: 'query', required: true, schema: { type: 'string', example: 'NIFTY' }, description: 'Index or stock symbol (e.g. NIFTY, BANKNIFTY, RELIANCE)' },
                    { name: 'expiry', in: 'query', schema: { type: 'string', example: '2026-08-27' }, description: 'Expiry date (ISO YYYY-MM-DD) — optional, defaults to nearest expiry' }
                ],
                responses: {
                    '200': {
                        description: 'Option chain data (v3 shape: records + top-level filtered totals)',
                        content: {
                            'application/json': {
                                example: {
                                    underlyingValue: 24200,
                                    timestamp: '2026-08-13T10:00:00Z',
                                    expiryDates: ['2026-08-20', '2026-08-27'],
                                    strikePrices: [24000, 24100, 24200],
                                    filtered: { CE: { totOI: 1000, totVol: 500 }, PE: { totOI: 900, totVol: 450 } },
                                    records: [{ strikePrice: 24200, CE: { openInterest: 100, buyPrice1: 50, sellPrice1: 55 }, PE: { openInterest: 90, buyPrice1: 45, sellPrice1: 48 } }]
                                }
                            }
                        }
                    }
                }
            }
        },
        '/api/fo/expiries': {
            get: {
                summary: 'Get F&O expiry dates',
                description: 'Returns available expiry dates for a symbol with weekly/monthly flags (weekly = ≤35 days to expiry for indices).',
                tags: ['F&O'],
                parameters: [
                    { name: 'symbol', in: 'query', required: true, schema: { type: 'string', example: 'NIFTY' }, description: 'Index or stock symbol (e.g. NIFTY, BANKNIFTY, RELIANCE)' }
                ],
                responses: {
                    '200': {
                        description: 'Expiry dates list (array)',
                        content: {
                            'application/json': {
                                example: [
                                    { symbol: 'NIFTY', expiryDate: '2026-08-20T00:00:00.000Z', daysToExpiry: 7, weekly: true },
                                    { symbol: 'NIFTY', expiryDate: '2026-08-27T00:00:00.000Z', daysToExpiry: 14, weekly: true },
                                    { symbol: 'NIFTY', expiryDate: '2026-09-24T00:00:00.000Z', daysToExpiry: 42, weekly: false }
                                ]
                            }
                        }
                    }
                }
            }
        },

        // ==================== GOOGLE SHEETS TRACKER (spec 20) ====================
        // v3.43.0, spec 20 — admin console for the append-only Tracker sheet.
        // All six routes are admin-only. The sheet is APPEND-ONLY and POSITIONAL:
        // nothing here ever rewrites a header, clears a range, or deletes a sheet
        // row, and every write is a single batched `values.append` (USER_ENTERED).
        // The `decisions` tab is deliberately NOT syncable (in-memory trace ring
        // only), so it is rejected by every write path.
        '/api/admin/google-sheets/status': {
            get: {
                summary: 'Tracker sheet status + per-tab drain state (admin)',
                description:
                    'Returns sheet configuration/header state plus, per tab, the drain picture. NOTE on `queued`: it is every row still marked UNDELIVERED, not a replay count. Most are sent by the next drain, but it also counts marker-write residue (the append reached the sheet and only the `delivered` flag write failed) which is deliberately never replayed and ages out with the retention window. `retained` is every row on disk (drained rows kept for the audit window), shown separately so retention is not misread as pending work. `unreadable`/`unreadableSeqs` list the undelivered rows that can never append — a drain stops at the first of them, which is why they are scanned from seq 0 and are individually addressable for removal.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                responses: {
                    '200': {
                        description:
                            '{ success, status, sync: { confirmThreshold, unreadableCap, tabs: [{ tab, queued, retained, unreadable, unreadableSeqs, cursor }] } }',
                    },
                    '401': { description: 'Unauthorized' },
                    '500': { description: 'Failed to read status' }
                }
            }
        },
        '/api/admin/google-sheets/config': {
            get: {
                summary: 'Read the Tracker sheet configuration (admin)',
                description:
                    'Returns the configured spreadsheet, display name, enabled flag, last sync stamp, and the per-tab drain cursors. The spreadsheet id is MASKED in the response; it is never echoed in full to the console.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                responses: {
                    '200': { description: '{ success, config: { sheetIdMasked, displayName, enabled, lastSyncAt, tabMarks } }' },
                    '401': { description: 'Unauthorized' }
                }
            },
            put: {
                summary: 'Update the Tracker sheet configuration (admin)',
                description:
                    'Sets the target spreadsheet id, display name, and/or the enabled flag. Requires at least one field. `sheetId` is validated as an opaque spreadsheet key (10-200 chars, [A-Za-z0-9-_]). Disabling is the kill switch for every producer export.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    sheetId: { type: 'string', minLength: 10, maxLength: 200, pattern: '^[A-Za-z0-9-_]+$' },
                                    displayName: { type: 'string', maxLength: 120 },
                                    enabled: { type: 'boolean' }
                                },
                                anyOf: [
                                    { required: ['sheetId'] },
                                    { required: ['displayName'] },
                                    { required: ['enabled'] }
                                ]
                            },
                            example: { sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0918273645', displayName: 'NSE Tracker', enabled: true }
                        }
                    }
                },
                responses: {
                    '200': { description: '{ success, config }' },
                    '400': { description: 'Invalid JSON body, or failed validation (`details` lists the issues)' },
                    '401': { description: 'Unauthorized' },
                    '500': { description: 'Failed to update configuration' }
                }
            }
        },
        '/api/admin/google-sheets/sync': {
            post: {
                summary: 'Drain captured rows to the Tracker sheet (admin)',
                description:
                    'Appends already-captured ledger rows to their tab, SEQUENTIALLY (parallel drains would interleave appends across tabs of one spreadsheet and race on the singleton config row). At-least-once by construction: a failed append does NOT advance the cursor, so the retry re-appends rather than losing rows. A corrupt ledger row is parked with its seq instead of being appended as `[]`, and the drain stops at the FIRST corrupt row so ordering is never broken; the rows behind it are sent after the operator removes it. Requires `confirmed: true` when a tab exceeds the confirmation threshold, so an accidental double-click cannot push a large backlog. `decisions` is rejected (not syncable); an empty or gated-off tab appends nothing. Rows are appended to the ledger either way, so every run is auditable.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    tabs: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', enum: ['swing', 'daily-rec', 'screener', 'custom', 'metrics'] }, description: 'Tabs to drain. `decisions` is not allowed.' },
                                    confirmed: { type: 'boolean', description: 'Required to append a backlog above the confirmation threshold.' }
                                },
                                required: ['tabs']
                            },
                            example: { tabs: ['swing', 'custom'], confirmed: true }
                        }
                    }
                },
                responses: {
                    '200': {
                        description:
                            '{ success, status, results: [{ tab, status, rows, remaining, cursor, unreadableSeqs?, detail? }], startedAt, finishedAt }. Per-tab `status` is one of drained | empty | failed | skipped | needs-confirmation | unreadable. NOTE `remaining` is the undelivered count, so it can stay > 0 after a fully successful drain when marker-write residue is present — that is not a stuck queue.',
                    },
                    '400': { description: 'Invalid JSON body, failed validation, or unknown tab(s)' },
                    '401': { description: 'Unauthorized' },
                    '500': { description: 'Sync failed' }
                }
            }
        },
        '/api/admin/google-sheets/ledger': {
            delete: {
                summary: 'Remove specific unreadable ledger rows (admin)',
                description:
                    'The ONLY path that destroys ledger rows, so it is guarded four ways before deleting anything: the mirror must be ready (503), every named seq must exist (404 — a seq that was never there must not be reported as cleaned), every named row must belong to the named tab (no cross-tab deletion), and every named row must be genuinely UNAPPENDABLE (a row that could still be sent is refused, since deleting it would drop data that never reached the sheet). Any guard failure aborts the whole request with 409 and deletes nothing, and the response reports the real number of rows removed. Capped at the documented max seqs per call.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    tab: { type: 'string', enum: ['swing', 'daily-rec', 'screener', 'custom', 'metrics'], description: 'The tab that must own every named seq.' },
                                    seqs: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'integer', minimum: 1 }, description: 'Exact ledger seqs to remove (from `unreadableSeqs`).' }
                                },
                                required: ['tab', 'seqs']
                            },
                            example: { tab: 'swing', seqs: [412, 413] }
                        }
                    }
                },
                responses: {
                    '200': { description: '{ success, tab, requested, deleted } — `deleted` is the number of rows actually removed.' },
                    '400': { description: 'Invalid JSON body, failed validation, or unknown tab' },
                    '401': { description: 'Unauthorized' },
                    '404': { description: 'One or more named seqs do not exist' },
                    '409': { description: 'A guard failed (row still syncable, cross-tab seq, or partial delete) — nothing was deleted' },
                    '503': { description: 'SQLite mirror not ready' }
                }
            }
        },
        '/api/admin/google-sheets/metrics': {
            get: {
                summary: 'Preview the recommendation-metrics snapshot (admin)',
                description:
                    'Computes the aggregate KPI snapshot from `RecommendationTracker` WITHOUT writing anything, so the console can show the exact row before appending it. KPIs: totalTracked, active, targetAchieved, stopLossHit, expired, winRate (%), netPnlAbs, netPnlPct (%), avgReturnPct (%), grossPnlAbs. Active picks are excluded from P&L; `target_achieved` values at `targetPrice`, `stop_loss_hit` at `stopLoss`, `expired` at the last known `currentPrice`. Values that are not computable stay `null` (rendered blank) rather than being coerced to 0. Returns `ok: false` with a reason when the database cannot be read — e.g. a P6003 plan-limit hold — and never fabricates an all-zero snapshot.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                responses: {
                    '200': { description: '{ success, ok: true, snapshot } | { success: true, ok: false, reason, snapshot: null }' },
                    '401': { description: 'Unauthorized' }
                }
            },
            post: {
                summary: 'Append the metrics snapshot to the metrics tab (admin)',
                description:
                    'Computes the same snapshot and appends it as one row to the `metrics` tab. Awaited rather than fire-and-forget, because this is a manual operator action and the console must report whether the row landed. Refuses to append an all-empty snapshot (totalTracked = 0) with 409 — a row of blanks is not a KPI and would quietly distort the series. A database hold returns 503 rather than writing a fabricated row. Success is audited as GOOGLE_SHEETS_APPEND_SUCCESS / _FAILED via the exporter.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    confirmed: { type: 'boolean', description: 'Acknowledges that the drain row cap applies.' }
                                }
                            }
                        }
                    }
                },
                responses: {
                    '200': { description: '{ success, tab: "metrics", outcome, snapshot } — `outcome` is "enabled" | "disabled" | "failed".' },
                    '400': { description: 'Invalid JSON body or failed validation' },
                    '401': { description: 'Unauthorized' },
                    '409': { description: 'No tracked recommendations to snapshot yet' },
                    '503': { description: 'Database unavailable (e.g. P6003 plan-limit hold) — nothing was written' }
                }
            }
        },
        '/api/admin/google-sheets/rescan': {
            post: {
                summary: 'Queue a Google Sheets re-scan as a worker task (admin)',
                description:
                    'Enqueues a re-scan of a producer as a background worker task and returns immediately with **202** `{ success, queued, taskId, tab }` — the scan never runs inside the HTTP request (a synchronous full scan exceeded the Netlify function timeout → 502). Poll `GET /api/admin/workers?taskId=<id>` for `{ task: { status, result, error } }`; on completion `task.result` carries `{ tab, appended, total, delegatedExport, executionMs, rowLimit }`. Only `screener` and `custom` are re-scannable. Request validation runs synchronously and is preserved: `screener` re-runs the unified screener with a forced refresh (fresh path already appends → `delegatedExport: true`), `custom` is pre-checked (exists + has a filter group) and re-runs the saved config awaiting export under a fresh run id (`delegatedExport: false`). Both are capped at the row limit; a disabled or failed export reports `appended: 0` rather than claiming success. Enqueue is audited as GOOGLE_SHEETS_RESCAN with the tab, config, and counts.',
                tags: ['Google Sheets'],
                security: securityAdmin,
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    tab: { type: 'string', enum: ['screener', 'custom'], description: 'Only these two tabs have a re-runnable producer.' },
                                    configId: { type: 'string', minLength: 1, description: 'Required for `custom` (the saved screener config); ignored for `screener`.' },
                                    categoryId: { type: 'string', minLength: 1, description: 'Optional screener category filter.' },
                                    templateIds: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', minLength: 1 }, description: 'Optional screener template filter.' }
                                },
                                required: ['tab']
                            },
                            example: { tab: 'custom', configId: 'cfg_abc123' }
                        }
                    }
                },
                responses: {
                    '202': { description: 'Re-scan queued: { success: true, queued: true, taskId, tab } — poll GET /api/admin/workers?taskId=<id> for status + result' },
                    '400': { description: 'Invalid JSON body, failed validation, unknown tab, or missing configId for a custom re-scan' },
                    '401': { description: 'Unauthorized' },
                    '404': { description: 'The named custom config does not exist' },
                    '409': { description: 'The saved config has no valid filter group' },
                    '500': { description: 'Unexpected error while enqueuing the re-scan task' },
                    '503': { description: 'Database unavailable (e.g. P6003 plan-limit hold), the plan-limit breaker is open, or the task could not be enqueued' }
                }
            }
        }
    }
};

export async function GET() {
    return NextResponse.json(openapi);
}
