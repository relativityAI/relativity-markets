import { Flex, Text, Button } from "@/compat/ui";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";

export default function NotFound() {
  return (
    <>
      <Helmet>
        <title>Page Not Found | Relativity</title>
        <meta name="description" content="The page you’re looking for doesn’t exist." />
      </Helmet>
      <Flex direction="column" align="center" justify="center" minH="60vh" gap={4}>
        <Text as="h1" fontSize="6xl" fontWeight={400} fontFamily="var(--font-display)" color="fg.muted">
          404
        </Text>
        <Text fontSize="lg" color="fg.muted">
          This page doesn’t exist.
        </Text>
        <Button asChild variant="surface" colorPalette="blue" mt={2}>
          <Link to="/">Go home</Link>
        </Button>
      </Flex>
    </>
  );
}
