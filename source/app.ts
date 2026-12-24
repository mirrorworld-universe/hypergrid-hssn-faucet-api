import bodyParser from 'body-parser';
import express, { Express, NextFunction, Request, Response, Router } from 'express';
import morgan from 'morgan';

export const createApp = (api: Router): Express => {
  const app: Express = express();

  /** Logging */
  app.use(morgan('combined'));
  /** Parse the request */
  app.use(express.urlencoded({ extended: false }));
  /** Takes care of JSON data */
  app.use(bodyParser.json());

  /** RULES OF OUR API */
  app.use((req, res, next) => {
    // set the CORS policy
    res.header('Access-Control-Allow-Origin', '*');
    // set the CORS headers
    res.header('Access-Control-Allow-Headers', 'origin, X-Requested-With, Content-Type, Accept, Authorization');
    // set the CORS method headers
    if (req.method === 'OPTIONS') {
      res.header('Access-Control-Allow-Methods', 'GET, PATCH, DELETE, POST');
      return res.status(200).json({});
    }
    next();
  });

  /** Routes */
  app.use('/', api);

  /** Error handling */
  app.use((req, res) => res.status(404).json({ message: 'not found, req_path: ' + req.path }));
  app.use((error: any, req: Request, res: Response, next: NextFunction) => {
    console.error('request failed:', error);
    if (res.headersSent) return next(error);
    const badRequest = error.status >= 400 && error.status < 500;
    return res.status(badRequest ? error.status : 503).json({ error: badRequest ? 'Bad request' : 'Please try again later.' });
  });

  return app;
};
