import { type RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('pages/WalletPage.vue'),
    // a repeated ?uri= arrives as an array, which the page's string prop would only warn about
    props: route => {
      const uri = route.query.uri;
      return { uri: typeof uri === 'string' ? uri : undefined };
    }
  },

  {
    path: '/:catchAll(.*)*',
    component: () => import('pages/ErrorNotFound.vue'),
  },
];

export default routes;
